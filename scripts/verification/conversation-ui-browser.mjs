// 对话页界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成 Pi / DPH 响应），
// 用合成数据经应用自身的接口写入对话历史、待处理权限请求与 SuperAgent 任务，
// 再用无头 Chrome 按视口 × 主题矩阵打开「智能助手」与「SuperAgent 管家」页面，截图并记录客观度量。
// 合成数据全部经应用服务写入，不改动产品代码：
//   - 助手对话历史 / 权限请求 / 流式输出：以合成登录态调用 POST /api/pi/submissions，
//     由合成 Pi 的 /run/stream 返回脚本化的 NDJSON 事件，服务端按真实链路落库；
//   - SuperAgent：POST /api/superagent/tasks（合成 DPH 传输层）与 /api/superagent/computer/tasks（合成电脑配对）；
//     排队态借用应用自身的任务台账 createSuperAgent()，因为派发器会把经接口创建的任务立刻改为进行中。
//   - 宿主命令授权：合成 Pi 运行任务时携带应用签发的授权通道，调用应用自己的 POST /api/pi/host-access/request，
//     服务端据此生成编号以 access: 开头的授权请求并挂到任务上（与真实链路相同）。直接往 Pi 流里写 access: 请求是无效的，
//     服务端会丢弃这类外部请求。
// 用法：ASTRAL_PLAYWRIGHT_MODULE=… node scripts/verification/conversation-ui-browser.mjs <dist目录> <输出目录>
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；
//          ASTRAL_CONV_MATRIX=1360x900:light,375x812:dark 可只跑部分组合（默认完整矩阵）；
//          ASTRAL_CONV_APP_ROOT 指定服务端源码所在工作树（默认为脚本所在工作树）。拍「改造前」时，
//          第一个参数给基线 dist，并把它指向基线工作树，服务端与页面就来自同一提交。
// 退出码：0 正常；1 存在页面脚本异常、外部网络请求、HTTP 5xx、横向溢出或场景未能呈现；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值。
import { openPaSettings } from './pa-controls.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const appRoot = resolve(process.env.ASTRAL_CONV_APP_ROOT || scriptRoot);
const distDir = resolve(process.argv[2] || resolve(appRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-conversation-ui'));
const chromePath =
  process.env.ASTRAL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VIEWPORTS = [
  [1360, 900],
  [1024, 768],
  [768, 1024],
  [375, 812],
  [320, 568],
];
const THEMES = ['light', 'dark'];
// primary 是汇总时采用的那张截图：对话区内容最完整、且度量最稳定的状态。
const SCENARIOS = [
  { id: 'assistant-history', label: '智能助手对话', page: 'pi', primary: 'timeline-expanded' },
  { id: 'assistant-approval', label: '权限审批', page: 'pi', primary: 'approval' },
  { id: 'superagent-tasks', label: 'SuperAgent 管家', page: 'superagent', primary: 'bottom' },
  { id: 'assistant-streaming', label: '流式输出', page: 'pi', primary: 'settled' },
];
const SUPERAGENT_PAGE = { id: 'superagent', label: '智能管家' };
const EVENT_KEYS = ['pageErrors', 'consoleErrors', 'httpErrors', 'externalRequests', 'requestFailures'];
const FULL_MATRIX = VIEWPORTS.flatMap(([width, height]) => THEMES.map((theme) => ({ width, height, theme })));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};
// 这些环境变量会让应用去读真实的 DPH / DSH 配置或连接真实服务，验收进程一律不继承。
const ISOLATED_ENV = [
  'SUPERAGENT_LOCAL_DPH_CONFIG',
  'DSH_REMOTE_ENABLED',
  'DSH_REMOTE_CHAT_ENABLED',
  'DSH_MANAGED_CONFIG',
  'DSH_REMOTE_ALLOWED_ORIGINS',
  'DSH_APP_TOOLS_URL',
  'SUPERAGENT_DPH_APP_TOOLS_URL',
  'DEEPSEEK_API_KEY',
  'PI_BRIDGE_URL',
  'PI_BRIDGE_TOKEN',
  'TERMINAL_BRIDGE_URL',
  'TERMINAL_BRIDGE_TOKEN',
];
const clearedEnv = [];
for (const name of ISOLATED_ENV)
  if (process.env[name] !== undefined) {
    delete process.env[name];
    clearedEnv.push(name);
  }

const matrixOverride = (process.env.ASTRAL_CONV_MATRIX || '').trim();
const combos = matrixOverride
  ? matrixOverride.split(',').map((item) => {
      const [size, theme] = item.trim().split(':');
      const found = FULL_MATRIX.find((c) => `${c.width}x${c.height}` === size && c.theme === theme);
      if (!found)
        setupFailure(
          'ASTRAL_CONV_MATRIX 里的组合不在矩阵内：' +
            item +
            '\n可选：' +
            FULL_MATRIX.map((c) => `${c.width}x${c.height}:${c.theme}`).join('，'),
        );
      return found;
    })
  : FULL_MATRIX;

const firstLine = (error) => String(error?.message || error).split('\n')[0].slice(0, 300);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freshBucket = () => ({
  pageErrors: [],
  consoleErrors: [],
  httpErrors: [],
  externalRequests: [],
  requestFailures: [],
  abortedRequests: 0,
  apiRequests: 0,
});
const blankRecord = (base, extra) => ({
  status: 'error',
  screenshot: null,
  metrics: null,
  ...base,
  ...Object.fromEntries(EVENT_KEYS.map((key) => [key, []])),
  abortedRequests: 0,
  apiRequests: 0,
  ...extra,
});
const navMissing = (message) => Object.assign(new Error(message), { code: 'NAV_MISSING' });

function setupFailure(message) {
  console.error('\n[对话页验收] 无法运行：\n' + message + '\n');
  process.exit(2);
}

let chromium;
const driverEntry = process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core';
try {
  ({ chromium } = await import(driverEntry));
} catch (error) {
  setupFailure(
    '无法加载浏览器驱动 "' +
      driverEntry +
      '"（' +
      (error.code || error.message) +
      '）。\n' +
      '工作树没有安装 playwright-core，请用 ASTRAL_PLAYWRIGHT_MODULE 指向本机可用的入口文件，例如：\n' +
      '  ASTRAL_PLAYWRIGHT_MODULE=/path/to/node_modules/playwright-core/index.mjs \\\n' +
      '    node scripts/verification/conversation-ui-browser.mjs dist out',
  );
}
if (!(await stat(resolve(distDir, 'index.html')).catch(() => null)))
  setupFailure(
    '构建产物目录里没有 index.html：' + distDir + '\n请先执行 npm run build，或把第一个参数指向有效的 dist 目录。',
  );
if (!(await stat(chromePath).catch(() => null)))
  setupFailure('找不到 Chrome 可执行文件：' + chromePath + '\n可用 ASTRAL_CHROME_PATH 指定路径。');
if (!(await stat(resolve(appRoot, 'server/index.mjs')).catch(() => null)))
  setupFailure('ASTRAL_CONV_APP_ROOT 里没有 server/index.mjs：' + appRoot);

// 应用进程内的全部出站请求只允许发往本机；任何外部地址都会被拒绝并记入结果。
const blockedFetches = [];
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url || '';
  let host = '';
  try {
    host = new URL(raw).host;
  } catch {}
  if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
    blockedFetches.push(raw.slice(0, 200));
    throw new Error('对话页验收禁止访问外部网络：' + host);
  }
  return nativeFetch(input, init);
};
const { createApp } = await import(pathToFileURL(resolve(appRoot, 'server/index.mjs')).href);
const { createSuperAgent } = await import(pathToFileURL(resolve(appRoot, 'server/superagent.mjs')).href);
const { createAppToolsPlugin } = await import(
  pathToFileURL(resolve(appRoot, 'integrations/dsh-app-tools/core.mjs')).href
);

// ---------------------------------------------------------------- 合成数据

// 把文本切成若干段，供流式输出逐段返回。
const streamText = (text, size = 24, gap = 160) =>
  (text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) || []).map((delta) => ({
    delay: gap,
    event: { type: 'text_delta', delta },
  }));
const usage = (input, output, responseMs) => ({
  delay: 0,
  event: { type: 'usage', usage: { input, output, cacheRead: 0, cacheWrite: 0 }, responseMs },
});

const T1_OUTPUT =
  '项目是一个 Node.js + TypeScript 的小型工程，入口在 `src/main.ts`，测试放在 `tests/`。我已新增示例脚本：\n\n' +
  '```ts\nexport function greet(name: string) {\n  return `你好，${name}`;\n}\n```\n\n' +
  '全部测试通过，可直接运行 `npm run test`。生成的文件见下方卡片。';
const T2_OUTPUT =
  '回归测试有 **1 个用例失败**，并且修复写入被拒绝：\n\n' +
  '- `tests/c.test.mjs`：断言期望 3，实际得到 4\n' +
  '- 写入失败：目标文件为只读\n\n' +
  '需要先把 `tests/` 目录切换为可写，我再继续修复。';
const T3_OUTPUT =
  '`useOptimistic` 用于在异步请求进行期间先展示乐观的结果，请求结束后自动切回真实状态。\n\n' +
  '```tsx\nconst [optimistic, setOptimistic] = useOptimistic(items, (state, next) => [...state, next]);\n```\n\n' +
  '后续步骤已经加入任务清单。';
const T4_OUTPUT =
  '## 结论\n\n| 项目 | 状态 |\n| --- | --- |\n| 目录结构 | 已确认 |\n| 示例脚本 | 已生成 |\n| 回归测试 | 1 个失败 |\n\n' +
  '下一步需要你把 `tests/` 目录切换为可写，我再继续。';
const T1_BACKUP = randomUUID();
// 历史对话：成功步骤、失败步骤、代码块、文件产出卡片（导出文件与文件修改记录）各有一组。
const HISTORY_TURNS = [
  {
    input: '帮我看一下这个项目的结构，并写一个示例脚本',
    events: [
      { delay: 0, event: { type: 'response_start' } },
      { delay: 0, event: { type: 'thinking_delta', delta: '先浏览目录，再读取入口文件，最后给出示例脚本。' } },
      { delay: 40, event: { type: 'tool_start', id: 't1-tree', name: 'project_tree', path: '.' } },
      {
        delay: 60,
        event: {
          type: 'tool_end',
          id: 't1-tree',
          output: 'src/\n  main.ts\n  utils/\ntests/\npackage.json',
          summary: '14 个文件',
        },
      },
      {
        delay: 40,
        event: { type: 'tool_start', id: 't1-test', name: 'bash', path: '', command: 'npm run test -- --silent' },
      },
      {
        delay: 60,
        event: { type: 'tool_output', id: 't1-test', output: 'PASS tests/a.test.mjs\nPASS tests/b.test.mjs' },
      },
      { delay: 40, event: { type: 'tool_end', id: 't1-test', exitCode: 0 } },
      {
        delay: 40,
        event: {
          type: 'tool_start',
          id: 't1-edit',
          name: 'project_edit',
          path: 'src/demo.ts',
          arguments: '{"path":"src/demo.ts"}',
        },
      },
      {
        delay: 60,
        event: {
          type: 'tool_end',
          id: 't1-edit',
          added: 18,
          removed: 2,
          summary: '新增示例脚本',
          backupId: T1_BACKUP,
          projectId: 'workspace',
        },
      },
      ...streamText(T1_OUTPUT),
      usage(1204, 186, 820),
      {
        delay: 0,
        event: {
          type: 'done',
          output: T1_OUTPUT,
          tools: [
            {
              id: 't1-edit',
              name: 'project_edit',
              path: 'src/demo.ts',
              status: 'done',
              added: 18,
              removed: 2,
              backupId: T1_BACKUP,
              projectId: 'workspace',
              summary: '新增示例脚本',
            },
          ],
          exports: [
            { name: '示例脚本.ts', content: 'export function greet(name: string) {\n  return `你好，${name}`;\n}\n' },
            { name: '验收说明.md', content: '# 验收说明\n\n- 示例脚本已生成\n- 测试全部通过\n' },
          ],
        },
      },
    ],
  },
  {
    input: '运行完整回归测试，并修复失败的用例',
    events: [
      { delay: 0, event: { type: 'response_start' } },
      { delay: 40, event: { type: 'tool_start', id: 't2-full', name: 'bash', path: '', command: 'npm run test:full' } },
      {
        delay: 60,
        event: { type: 'tool_output', id: 't2-full', output: 'FAIL tests/c.test.mjs\n  expected 3, received 4' },
      },
      { delay: 40, event: { type: 'tool_end', id: 't2-full', error: '测试命令以退出码 1 结束', exitCode: 1 } },
      {
        delay: 40,
        event: {
          type: 'tool_start',
          id: 't2-fix',
          name: 'project_edit',
          path: 'tests/c.test.mjs',
          arguments: '{"path":"tests/c.test.mjs"}',
        },
      },
      { delay: 60, event: { type: 'tool_end', id: 't2-fix', error: '文件为只读，无法写入：tests/c.test.mjs' } },
      ...streamText(T2_OUTPUT),
      usage(1530, 142, 640),
      {
        delay: 0,
        event: {
          type: 'done',
          output: T2_OUTPUT,
          tools: [
            { id: 't2-full', name: 'bash', path: '', status: 'error', exitCode: 1, command: 'npm run test:full' },
            { id: 't2-fix', name: 'project_edit', path: 'tests/c.test.mjs', status: 'error' },
          ],
        },
      },
    ],
  },
  {
    input: '查一下 React 19 的 useOptimistic 怎么用，并整理成待办',
    events: [
      { delay: 0, event: { type: 'response_start' } },
      {
        delay: 40,
        event: { type: 'tool_start', id: 't3-search', name: 'web_search', path: '', arguments: '{"query":"React 19 useOptimistic"}' },
      },
      { delay: 60, event: { type: 'tool_end', id: 't3-search', output: 'react.dev/reference/react/useOptimistic …' } },
      {
        delay: 40,
        event: {
          type: 'tool_start',
          id: 't3-fetch',
          name: 'fetch_content',
          path: '',
          arguments: '{"url":"https://react.dev/reference/react/useOptimistic"}',
        },
      },
      { delay: 60, event: { type: 'tool_end', id: 't3-fetch', output: 'useOptimistic(previousState, reducer) …' } },
      { delay: 40, event: { type: 'tool_start', id: 't3-todo', name: 'todo', path: '' } },
      {
        delay: 60,
        event: {
          type: 'tool_end',
          id: 't3-todo',
          todos: [
            { id: '1', text: '阅读官方文档', status: 'completed' },
            { id: '2', text: '在示例中应用 useOptimistic', status: 'in_progress' },
            { id: '3', text: '补充测试', status: 'pending' },
          ],
        },
      },
      ...streamText(T3_OUTPUT),
      usage(980, 210, 710),
      { delay: 0, event: { type: 'done', output: T3_OUTPUT, tools: [] } },
    ],
  },
  {
    input: '总结一下目前的结论',
    events: [
      { delay: 0, event: { type: 'response_start' } },
      ...streamText(T4_OUTPUT),
      usage(640, 96, 380),
      { delay: 0, event: { type: 'done', output: T4_OUTPUT, tools: [] } },
    ],
  },
];
// 权限审批对话：一条确认式授权请求 + 一条提问式请求；流保持打开，两条请求一直等待处理。
const APPROVAL_INPUT = '把 README 里的安装步骤更新一下，然后跑一遍安装检查';
const APPROVAL_EVENTS = [
  { delay: 0, event: { type: 'response_start' } },
  { delay: 80, event: { type: 'text_delta', delta: '我准备修改 README.md 并运行安装检查，需要你先确认：' } },
  {
    delay: 80,
    event: {
      type: 'extension_ui_request',
      id: 'approval-readme',
      method: 'confirm',
      title: '需要授权：修改 README.md 并运行安装检查',
      message: '将写入 1 个文件，并执行 `npm run install:check`。授权仅对本次任务有效。',
    },
  },
  {
    delay: 80,
    event: {
      type: 'extension_ui_request',
      id: 'question-install',
      method: 'select',
      title: '安装检查失败时你希望怎么处理？',
      message: '如果检查命令返回非零退出码，请选择后续处理方式。',
      options: ['停下来等我确认', '自动回滚修改', '填写其他答案'],
      source: 'ask_user',
      questionId: 'q-install-failure',
      toolCallId: 'call-install-check',
    },
  },
];
// 流式输出：分段到达，代码围栏跨段出现，便于观察分段更新时的动画。
const STREAM_INPUT = '用三句话说明流式输出是什么';
const STREAM_OUTPUT =
  '流式输出是模型一边生成一边返回结果的方式。\n\n' +
  '它让首字出现得更早，用户不必等待完整回复；\n\n' +
  '```js\nfor await (const chunk of stream) render(chunk);\n```\n\n' +
  '界面只需要把新到达的片段追加到当前消息。';
const STREAM_EVENTS = [
  { delay: 0, event: { type: 'response_start' } },
  ...streamText(STREAM_OUTPUT, 20, 220),
  usage(320, 88, 0),
  { delay: 0, event: { type: 'done', output: STREAM_OUTPUT, tools: [] } },
];

// 合成 Pi：不联网，按请求编号返回脚本化的 NDJSON 流；其余路径返回确定性内容。
const piPaths = new Map();
const piScripts = new Map();
const heldStreams = new Set();
let runRequests = 0;
let unknownRunRequests = 0;
let hostAccessRequests = 0;
const hostAccessStates = [];
// 琥珀卡的正文读数：字体、对齐、换行方式与原始文本，用于判断换行是否来自文本本身。
let hostApprovalText = null;
function ndjson(events, hold) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      if (hold) heldStreams.add(controller);
      for (const { delay, event } of events) {
        if (delay) await sleep(delay);
        // 验收结束时会主动关闭挂起的流。
        if (hold && !heldStreams.has(controller)) break;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          break;
        }
      }
      if (!hold) {
        heldStreams.delete(controller);
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } });
}
const piConfig = {
  url: 'http://conversation-ui-fixture-pi',
  token: 'synthetic-fixture',
  fetch: async (url, options = {}) => {
    const path = new URL(url).pathname;
    piPaths.set(path, (piPaths.get(path) || 0) + 1);
    if (path === '/health')
      return Response.json({
        ready: true,
        streaming: true,
        attachments: true,
        projectFiles: true,
        nativeSessions: false,
      });
    if (path === '/projects')
      return Response.json({ projects: [{ id: 'workspace', name: '验收示例项目', readOnly: false }] });
    if (path === '/sessions/context')
      return Response.json({ model: 'synthetic-fixture-model', contextWindow: 128000 });
    if (path === '/schedules/pending') return Response.json({ runs: [] });
    if (path === '/cancel') return Response.json({ ok: true });
    if (path === '/run/stream') {
      runRequests++;
      const payload = JSON.parse(options.body);
      // 浏览器里真实发送的消息由页面自己生成编号，按消息内容匹配流式脚本。
      const script =
        piScripts.get(payload.requestId) ??
        (payload.input === STREAM_INPUT ? { events: STREAM_EVENTS, hold: false } : null);
      if (!script) {
        unknownRunRequests++;
        return ndjson(
          [
            { delay: 0, event: { type: 'text_delta', delta: '合成回复。' } },
            { delay: 0, event: { type: 'done', output: '合成回复。', tools: [] } },
          ],
          false,
        );
      }
      // 脚本要求时，合成 Pi 像真实插件那样为一条宿主命令申请授权。
      if (script.hostAccess && payload.hostAccess?.token) void requestHostAccess(payload.hostAccess);
      return ndjson(script.events, script.hold);
    }
    return Response.json({ ok: true });
  },
};
// 宿主命令授权申请：请求地址与令牌来自运行参数里的 hostAccess，由应用在派发任务时签发；
// 地址是不带 /request 的通道根地址，与真实插件一致由调用方拼上 /request。
async function requestHostAccess({ url, token }) {
  hostAccessRequests++;
  try {
    const response = await fetch(url.replace(/\/$/, '') + '/request', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callId: 'call-install-check',
        target: 'pi',
        command: 'npm run install:check',
        cwd: '/workspace',
        reason: '验证 README 中的安装检查命令可以在宿主执行',
      }),
    });
    hostAccessStates.push(response.status + (response.ok ? '' : ' ' + (await response.text()).slice(0, 120)));
  } catch (error) {
    hostAccessStates.push('failed ' + firstLine(error));
  }
}

// 合成 DPH 传输层：接口与 tests/superagent-dph.test.mjs 相同，执行记录按脚本逐步追加。
const dphOwnerId = { value: null };
const dphSessions = new Map();
const dphTimers = new Set();
function dphEmit(session, type, data) {
  const event = { type, seq: session.records.length, time: Date.now(), data };
  session.records.push({ type: 'event', event });
  session.plugin?.observe(session.agent, event);
}
function dphLater(session, delay, type, data) {
  const timer = setTimeout(() => {
    dphTimers.delete(timer);
    dphEmit(session, type, data);
  }, delay);
  dphTimers.add(timer);
}
const dphCall = (callId, name, args) => ({ turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) });
const dphResult = (callId, text, isError = false) => ({
  turn: 1,
  step: 1,
  message: { source: { callId }, isError, content: [{ type: 'text', text }] },
});
// 进行中：两步已完成、第三步一直不返回，任务保持进行中，管家页显示内联步骤条。
function dphPlayRunning(session) {
  dphLater(session, 400, 'tool/call', dphCall('c1', 'read_file', { path: 'docs/progress.md' }));
  dphLater(session, 900, 'tool/result', dphResult('c1', '已读取 42 行进展记录'));
  dphLater(session, 1300, 'tool/call', dphCall('c2', 'run_checks', { command: 'npm run test -- --silent' }));
  dphLater(session, 2000, 'tool/result', dphResult('c2', '18 项检查全部通过'));
  dphLater(session, 2400, 'tool/call', dphCall('c3', 'summarize_progress', { scope: 'this-week' }));
}
function dphPlayDone(session, text) {
  dphLater(session, 300, 'tool/call', dphCall('c1', 'agenda.list', { range: 'this-week' }));
  dphLater(session, 700, 'tool/result', dphResult('c1', '本周共有 6 项日程'));
  dphLater(session, 1000, 'assistant/message', {
    turn: 1,
    step: 1,
    message: { content: [{ type: 'text', text }], usage: { inputTokens: 312, outputTokens: 74 } },
  });
  dphLater(session, 1200, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  setTimeout(() => {
    session.passive.running = false;
  }, 1250);
}
function dphPlayFailed(session, message) {
  dphLater(session, 300, 'tool/call', dphCall('c1', 'run_checks', { command: 'npm run test:full' }));
  dphLater(session, 800, 'tool/result', dphResult('c1', message, true));
  dphLater(session, 1100, 'turn/end', { turn: 1, reason: { kind: 'error', error: { message } } });
  setTimeout(() => {
    session.passive.running = false;
  }, 1150);
}
const DPH_TASKS = {
  running: {
    status: 'running',
    title: '整理本周项目进展',
    input: '汇总本周项目进展，并列出下周待办',
    play: dphPlayRunning,
  },
  succeeded: {
    status: 'succeeded',
    title: '核对日程与截止风险',
    input: '核对本周日程，标出有延期风险的事项',
    play: (session) =>
      dphPlayDone(session, '本周共有 6 项日程，其中 2 项存在延期风险：接口联调与验收材料。'),
  },
  failed: {
    status: 'failed',
    title: '运行回归测试并修复失败用例',
    input: '运行完整回归测试并修复失败用例',
    play: (session) => dphPlayFailed(session, '检查命令退出码为 1，3 个用例失败，自动修复未完成。'),
  },
};
const dphTransport = {
  get ownerId() {
    return dphOwnerId.value;
  },
  target: {
    connectionId: randomUUID(),
    projectId: randomUUID(),
    projectName: '演示 DPH 工作区',
    location: 'computer',
  },
  async available() {
    return true;
  },
  async create({ sessionId, endpoint }) {
    const agent = { id: sessionId };
    const plugin = createAppToolsPlugin({ endpoint, now: Date.now });
    const session = { agent, plugin, records: [], passive: { running: true, pendingInput: [] } };
    dphSessions.set(sessionId, session);
    dphEmit(session, 'permission/preset', { preset: 'read-only' });
    return { sessionId };
  },
  async bindAppTools(sessionId, payload) {
    const session = dphSessions.get(sessionId);
    const proof = await session.plugin.bind({ agent: session.agent, rawInput: JSON.stringify(payload) });
    if (proof.kind !== 'success') throw new Error('合成 DPH 工具绑定失败：' + proof.text);
    return JSON.parse(proof.text);
  },
  async prompt(p) {
    const session = dphSessions.get(p.sessionId);
    dphEmit(session, 'turn/start', { turn: 1 });
    dphEmit(session, 'user/message', {
      turn: 1,
      source: { kind: 'user', rpcId: p.promptId },
      content: [{ type: 'text', text: p.text }],
    });
    const script = Object.values(DPH_TASKS).find((item) => item.input === p.text);
    if (script) script.play(session);
    return { accepted: true };
  },
  async read(id) {
    const session = dphSessions.get(id);
    return { sessionId: id, records: session.records, passive: session.passive, interactions: [] };
  },
  async cancel(id) {
    const session = dphSessions.get(id);
    dphEmit(session, 'turn/end', { turn: 1, reason: { kind: 'aborted' } });
    session.passive.running = false;
    return { accepted: true };
  },
  async open() {
    return { ok: true };
  },
};

// SuperAgent 的排队任务与待授权任务。
const QUEUED_TASK = { title: '归档上周会议纪要', input: '归档上周会议纪要，并生成索引' };
const APPROVAL_TASK = {
  title: '修改演示工作项目的 README，补一行验收备注',
  input: '修改演示工作项目的 README，补一行验收备注',
};
// 管家页的用户消息保存在浏览器本地存储里；真实页面提交任务时会同时写入一条用户消息和一条「已交给助手处理」回执，
// 这里按同样的格式预置。进行中任务要有对应的消息，页面才会为它拉取执行步骤。
function buildChatRows(tasks) {
  const day = new Date().toISOString().slice(0, 10);
  const at = (index) => new Date(day + 'T09:' + String(12 + index * 8).padStart(2, '0') + ':00').toISOString();
  const rows = [
    {
      id: 'superagent-welcome',
      role: 'assistant',
      text: '你好，我是你的智能管家。需要安排、查资料或跟进的事，都可以告诉我。',
      createdAt: new Date(0).toISOString(),
    },
  ];
  [tasks.succeeded, tasks.failed, tasks.running, tasks.approval].forEach((task, index) => {
    const time = at(index);
    rows.push({ id: 'seed-user-' + index, role: 'user', text: task.input, createdAt: time, attachments: [] });
    rows.push({
      id: 'seed-user-' + index + '-receipt',
      role: 'assistant',
      text: task.authorizationRequest ? '修改项目文件需要你的授权，请在下面确认。' : '已交给助手处理，进展会在这里持续更新。',
      createdAt: time,
      taskId: task.id,
      state: 'delegated',
    });
  });
  return rows;
}

// ---------------------------------------------------------------- 页面内执行的度量

// 判断目标页面是否已经渲染。序列化后在页面内执行，不能引用外部变量。
function pageLanded(spec) {
  if (spec.id === 'superagent') return !!document.querySelector('section.superagent-caretaker.is-page');
  return !!document.querySelector('main.assistant-main') && !document.querySelector('header.topbar');
}

// 读取壳层几何、对话区字号、关键结构与审批容器样式，数值保留一位小数，便于两次运行比对。
function measureConversation(spec) {
  const round = (n) => Math.round(n * 10) / 10;
  const describe = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const cssVisible =
      cs.visibility !== 'hidden' &&
      cs.display !== 'none' &&
      Number(cs.opacity) > 0.01 &&
      r.width > 0 &&
      r.height > 0;
    const onScreen = r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
    return {
      x: round(r.left),
      y: round(r.top),
      right: round(r.right),
      bottom: round(r.bottom),
      width: round(r.width),
      height: round(r.height),
      centerY: round(r.top + r.height / 2),
      cssVisible,
      onScreen,
      visible: cssVisible && onScreen,
    };
  };
  // 实际渲染出来（有尺寸、未被隐藏）；不要求在视口内，因为对话区可以滚动。
  const rendered = (el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return (
      cs.visibility !== 'hidden' &&
      cs.display !== 'none' &&
      Number(cs.opacity) > 0.01 &&
      r.width > 0 &&
      r.height > 0
    );
  };
  const pick = (selector) => {
    const views = [...document.querySelectorAll(selector)].map(describe);
    return { count: views.length, visibleCount: views.filter((v) => v.visible).length, view: views.find((v) => v.visible) || null };
  };
  const html = document.documentElement;
  const sidebarEl = document.querySelector('aside.sidebar');
  const sidebarView = describe(sidebarEl);
  let header = null;
  for (const selector of ['header.topbar', 'header.assistant-workspace-heading']) {
    const found = pick(selector);
    if (found.count) {
      header = { selector, count: found.count, visibleCount: found.visibleCount, ...(found.view || { visible: false }) };
      break;
    }
  }
  const actions = pick('.topbar-actions');
  const pill = pick('.connection-pill');
  const bottomNav = document.querySelector('nav.mobile-bottom-nav');
  const pet = document.querySelector('.pet-overlay');
  const sprite = document.querySelector('.pet-overlay-sprite');
  const petView = describe(pet);
  const spriteView = describe(sprite);
  // 桌宠真正可交互的区域，是精灵矩形按 clip-path 裁掉透明边距后的部分；隐藏时没有热区。
  let petHit = petView?.visible ? (spriteView?.cssVisible ? spriteView : petView) : null;
  if (sprite && petHit) {
    const raw = /inset\(([^)]*)\)/.exec(getComputedStyle(sprite).clipPath || '');
    if (raw) {
      const values = raw[1]
        .split(/\s+round\s+/)[0]
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (values.every((v) => /^-?[\d.]+px$/.test(v))) {
        const px = values.map(parseFloat);
        const [top, right, bottom, left] =
          px.length === 1
            ? [px[0], px[0], px[0], px[0]]
            : px.length === 2
              ? [px[0], px[1], px[0], px[1]]
              : px.length === 3
                ? [px[0], px[1], px[2], px[1]]
                : px;
        petHit = {
          ...petHit,
          x: petHit.x + left,
          y: petHit.y + top,
          right: petHit.right - right,
          bottom: petHit.bottom - bottom,
          width: petHit.width - left - right,
          height: petHit.height - top - bottom,
        };
      }
    }
  }
  // 桌宠压住可点击控件？用真实可交互矩形与视口内的可见控件求交叠。
  let petIntersections = null;
  if (petView?.visible) {
    const hit = petHit;
    const left = Math.max(hit.x, 0);
    const right = Math.min(hit.right, innerWidth);
    const top = Math.max(hit.y, 0);
    const bottom = Math.min(hit.bottom, innerHeight);
    const found = [];
    const clickable = document.querySelectorAll(
      'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="link"], [role="switch"], [role="menuitem"], [contenteditable="true"]',
    );
    for (const el of clickable) {
      if (pet.contains(el)) continue;
      const view = describe(el);
      if (!view?.visible) continue;
      const width = Math.min(view.right, right) - Math.max(view.x, left);
      const height = Math.min(view.bottom, bottom) - Math.max(view.y, top);
      if (width <= 0.5 || height <= 0.5) continue;
      const className = typeof el.className === 'string' ? el.className : '';
      found.push({
        tag: el.tagName.toLowerCase(),
        className: className.slice(0, 80),
        label: (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 40),
        width: round(width),
        height: round(height),
        area: round(width * height),
      });
    }
    found.sort((a, b) => b.area - a.area);
    petIntersections = { count: found.length, elements: found.slice(0, 12) };
  }
  // 对话区：助手页取消息内容区，管家页取包含消息与审批区的会话容器。
  const areaSelectors =
    spec.page === 'superagent'
      ? ['.superagent-conversation', '.superagent-caretaker-messages']
      : ['.pi-message-content', '.pi-messages'];
  let area = null;
  let areaSelector = null;
  for (const selector of areaSelectors) {
    const found = [...document.querySelectorAll(selector)].find(rendered);
    if (found) {
      area = found;
      areaSelector = selector;
      break;
    }
  }
  const areaView = describe(area);
  // 字号审计：对话区内直接含非空白文字、且实际渲染出来的元素（不含仅供读屏的 .sr-only）。
  const selectorOf = (el) => {
    const part = (node) => {
      const cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
      return node.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
    };
    const parent = el.parentElement;
    return (parent && parent !== area ? part(parent) + ' > ' : '') + part(el);
  };
  const audit = (scope) => {
    const items = [];
    for (const el of area.querySelectorAll('*')) {
      if (!rendered(el) || el.closest('.sr-only')) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      if (scope && !el.closest(scope)) continue;
      items.push({
        size: parseFloat(getComputedStyle(el).fontSize),
        selector: selectorOf(el),
        text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 36),
      });
    }
    const sizes = items.map((item) => item.size);
    const histogram = {};
    for (const size of sizes) histogram[size + 'px'] = (histogram[size + 'px'] || 0) + 1;
    return {
      count: items.length,
      min: sizes.length ? Math.min(...sizes) : null,
      max: sizes.length ? Math.max(...sizes) : null,
      small: items.filter((item) => item.size < 12).length,
      histogram,
      samples: items
        .slice()
        .sort((a, b) => a.size - b.size)
        .slice(0, 10),
    };
  };
  const fontAudit = area
    ? {
        all: audit(null),
        executionProcess: audit('details.execution-process, .exec-timeline'),
        approval: audit('form.plugin-request, .approval-card, .superagent-computer-approval'),
        workCard: audit('.work-card, .superagent-chat-bubble.is-work-card'),
        inlineSteps: audit('[data-work-steps-inline]'),
      }
    : null;
  // 关键结构：新旧类名都统计，改造前后用同一份结果对比。
  const countGroup = (selectors) => {
    const bySelector = {};
    let total = 0;
    let visible = 0;
    for (const selector of selectors) {
      const els = [...(area?.querySelectorAll(selector) || [])];
      bySelector[selector] = els.length;
      total += els.length;
      visible += els.filter(rendered).length;
    }
    return { total, rendered: visible, bySelector };
  };
  const structures = area
    ? {
        executionProcess: countGroup(['details.execution-process', '.exec-timeline']),
        executionProcessWithError: countGroup([
          'details.execution-process.has-error',
          '.exec-timeline.has-error',
          '.exec-timeline[data-state="error"]',
        ]),
        steps: countGroup(['.process-step', '.exec-step']),
        codeBlocks: countGroup(['.pi-code', '.code-card']),
        permissionRequests: countGroup(['form.plugin-request', '.approval-card']),
        workCards: countGroup(['.work-card']),
        workCardsLegacy: countGroup(['.superagent-chat-bubble.is-work-card']),
        inlineSteps: countGroup(['[data-work-steps-inline]']),
        inlineStepItems: countGroup(['[data-work-steps-inline] li', '[data-work-steps-inline] .work-step']),
        stepsExpanded: countGroup(['[data-work-steps]']),
        artifactCards: countGroup(['.chat-files .chat-file']),
        fileChanges: countGroup(['.file-changes']),
        toolRows: countGroup(['.tool-row']),
        turns: countGroup(['.pi-turn']),
        assistantMessages: countGroup(['.message.assistant']),
        superagentChatRows: countGroup(['.superagent-chat-row']),
        superagentTaskStatuses: countGroup(['.superagent-task-status']),
      }
    : null;
  const taskStatuses = {};
  for (const el of area?.querySelectorAll('.superagent-task-status[data-status]') || [])
    taskStatuses[el.getAttribute('data-status')] = (taskStatuses[el.getAttribute('data-status')] || 0) + 1;
  // 审批容器的计算样式：边框色、背景色、圆角，用来确认改造前后是否变为琥珀色卡片。
  const approvalSelectors =
    spec.page === 'superagent'
      ? ['.superagent-computer-approval', '.approval-card', 'form.plugin-request']
      : ['form.plugin-request', '.approval-card', '.superagent-computer-approval'];
  const approvals = [];
  for (const selector of approvalSelectors)
    for (const el of area?.querySelectorAll(selector) || []) {
      if (!rendered(el)) continue;
      const cs = getComputedStyle(el);
      approvals.push({
        selector,
        tone: el.getAttribute('data-tone'),
        label: (el.getAttribute('aria-label') || el.querySelector('strong')?.textContent || '').trim().slice(0, 40),
        borderColor: cs.borderTopColor,
        borderWidth: cs.borderTopWidth,
        borderStyle: cs.borderTopStyle,
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        borderRadius: cs.borderRadius,
        rect: describe(el),
      });
    }
  const scroller =
    spec.page === 'superagent'
      ? document.querySelector('.superagent-caretaker-messages')
      : document.querySelector('.pi-messages');
  return {
    viewport: { innerWidth, innerHeight, scrollWidth: html.scrollWidth, scrollHeight: html.scrollHeight },
    bodyScrollWidth: document.body.scrollWidth,
    windowScrollY: Math.round(window.scrollY),
    overflowX: html.scrollWidth > innerWidth,
    theme: { expected: spec.theme, actual: html.dataset.theme ?? null },
    crumb: document.querySelector('header.topbar .crumb b')?.textContent ?? null,
    area: areaView && {
      selector: areaSelector,
      rect: areaView,
      scrollHeight: scroller?.scrollHeight ?? null,
      clientHeight: scroller?.clientHeight ?? null,
      scrollTop: Math.round(scroller?.scrollTop ?? 0),
      atBottom: scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4 : null,
    },
    fontAudit,
    structures,
    taskStatuses,
    approvals,
    sidebar: sidebarView && {
      width: sidebarView.width,
      visible: sidebarView.visible,
      open: sidebarEl.classList.contains('open'),
      rect: sidebarView,
    },
    header,
    topbarActions: { count: actions.count, visibleCount: actions.visibleCount, rect: actions.view },
    connectionPill: {
      count: pill.count,
      visibleCount: pill.visibleCount,
      text: document.querySelector('.connection-pill')?.textContent?.trim() ?? null,
      rect: pill.view,
    },
    bottomNav: bottomNav
      ? {
          rect: describe(bottomNav),
          labels: [...bottomNav.querySelectorAll('button')].map((button) => ({
            label: (button.getAttribute('aria-label') || button.textContent || '').trim().replace(/\s+/g, ' '),
            current: button.getAttribute('aria-current') === 'page',
          })),
        }
      : null,
    pet: pet
      ? {
          rect: petView,
          hitRect: petHit,
          zIndex: getComputedStyle(pet).zIndex,
          position: getComputedStyle(pet).position,
          intersectsClickable: petIntersections,
        }
      : null,
    htmlData: Object.fromEntries(
      [...html.attributes]
        .filter((a) => a.name.startsWith('data-'))
        .map((a) => [a.name, a.value]),
    ),
  };
}

// 页面内滚动定位与展开。序列化后执行，不能引用外部变量。
const scrollToTop = () => {
  for (const el of document.querySelectorAll('.pi-messages,.superagent-caretaker-messages')) el.scrollTop = 0;
  window.scrollTo({ top: 0, behavior: 'instant' });
};
const scrollToBottom = () => {
  for (const el of document.querySelectorAll('.pi-messages,.superagent-caretaker-messages'))
    el.scrollTop = el.scrollHeight;
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
};
// 按优先级定位到第一个匹配的元素；参数为 [选择器列表, 对齐方式]。
const scrollToFirst = ([selectors, block]) => {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el) {
      el.scrollIntoView({ block, behavior: 'instant' });
      return;
    }
  }
};
// 折叠或展开全部执行过程分组与步骤。分组摘要的点击由组件状态控制，这里直接派发点击。
const setTimelineOpen = (open) => {
  for (const el of document.querySelectorAll('details.execution-process, .exec-timeline'))
    if (!!el.open !== open) el.querySelector(':scope > summary')?.click();
  for (const el of document.querySelectorAll('details.process-step, .exec-step'))
    if (!!el.open !== open) el.querySelector(':scope > summary')?.click();
};
// 向上滚动离开底部，让「回到最新」悬浮胶囊出现；窗口本身停在底部，输入框保持可见。
const scrollAwayFromBottom = () => {
  for (const el of document.querySelectorAll('.pi-messages,.superagent-caretaker-messages')) {
    const distance = Math.min(360, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - distance);
  }
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
};
// 页面内执行的矩形读数；page.evaluate 的函数会被序列化，辅助函数必须写在函数体内。
const rectReader = `
  const measureRect = (el) => {
    const r = el.getBoundingClientRect();
    const round = (n) => Math.round(n * 10) / 10;
    return {
      top: round(r.top),
      bottom: round(r.bottom),
      left: round(r.left),
      right: round(r.right),
      width: round(r.width),
      height: round(r.height),
      centerX: round(r.left + r.width / 2),
      centerY: round(r.top + r.height / 2),
    };
  };`;
// 「回到最新」胶囊与输入框、滚动区的位置关系。
const measureJumpLatest = new Function(`
${rectReader}
  const pill = document.querySelector('button.pi-jump-latest');
  if (!pill) return null;
  const composer = document.querySelector('.assistant-composer');
  const scroller = document.querySelector('.pi-messages');
  return {
    pill: measureRect(pill),
    composer: composer ? measureRect(composer) : null,
    scroller: scroller ? measureRect(scroller) : null,
    parent: measureRect(pill.parentElement),
    viewport: { width: innerWidth, height: innerHeight },
  };
`);
// 已完成的管家卡：「已完成」状态与「查看执行对话」的位置关系，以及卡片的内边距。
const measureCompletedCard = new Function(`
${rectReader}
  const link = [...document.querySelectorAll('.superagent-source-button')].find((el) =>
    (el.textContent || '').includes('查看执行对话'),
  );
  if (!link) return null;
  const style = (el) => {
    const cs = getComputedStyle(el);
    return {
      fontSize: cs.fontSize,
      lineHeight: cs.lineHeight,
      color: cs.color,
      paddingTop: cs.paddingTop,
      paddingRight: cs.paddingRight,
      paddingBottom: cs.paddingBottom,
      paddingLeft: cs.paddingLeft,
    };
  };
  const card = link.closest('.superagent-chat-bubble');
  // 元信息行：进行中的工作卡带 .superagent-task-meta，已完成后的回执卡是不带类名的 small。
  const meta = link.closest('small');
  // 左侧是状态文字；已完成卡的回执没有状态文字时取计时。
  const status = meta?.querySelector('.superagent-task-meta-status, .superagent-work-elapsed');
  const icon = link.querySelector('svg');
  const pill = document.querySelector('button.pi-jump-latest');
  const cx = link.getBoundingClientRect().left + link.getBoundingClientRect().width / 2;
  const cy = link.getBoundingClientRect().top + link.getBoundingClientRect().height / 2;
  return {
    card: card ? { ...measureRect(card), ...style(card) } : null,
    meta: meta ? measureRect(meta) : null,
    status: status ? { ...measureRect(status), ...style(status), text: (status.textContent || '').trim() } : null,
    link: { ...measureRect(link), ...style(link) },
    icon: icon ? measureRect(icon) : null,
    pill: pill ? { ...measureRect(pill), opacity: getComputedStyle(pill).opacity } : null,
    stack: document.elementsFromPoint(cx, cy).slice(0, 4).map((el) => el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\\s+/).join('.')),
  };
`);
// 监听页面内全部 CSS 动画的开始 / 结束 / 取消，记录目标与所属回合。
function armAnimationProbe() {
  if (window.__convProbe) return;
  const probe = { events: [], installedAt: Math.round(performance.now()) };
  const describe = (t) => {
    const path = [];
    for (let n = t; n && n.nodeType === 1 && path.length < 4; n = n.parentElement) {
      const cls = typeof n.className === 'string' ? n.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
      path.unshift(n.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : ''));
    }
    return path.join(' > ');
  };
  const record = (type) => (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const turn = t.closest('.pi-turn');
    probe.events.push({
      type,
      name: e.animationName,
      pseudo: e.pseudoElement || '',
      target: describe(t),
      turnId: turn?.getAttribute('data-message-id') || null,
      streaming: !!turn?.classList.contains('streaming-turn'),
      assistant: !!t.closest('.message.assistant'),
      at: Math.round(performance.now()),
    });
  };
  for (const type of ['animationstart', 'animationend', 'animationcancel'])
    document.addEventListener(type, record(type), true);
  window.__convProbe = probe;
}
const readStreamState = (before) => {
  const turn = [...document.querySelectorAll('.pi-turn')].find(
    (n) => !before.includes(n.getAttribute('data-message-id')),
  );
  const assistant = turn?.querySelector('.message.assistant');
  return {
    turnId: turn?.getAttribute('data-message-id') || null,
    streaming: !!turn?.classList.contains('streaming-turn'),
    incomplete: !!turn?.classList.contains('task-incomplete'),
    textLength: assistant?.textContent?.length ?? 0,
    animEvents: window.__convProbe?.events.length ?? 0,
    now: Math.round(performance.now()),
  };
};
const readAnimationResult = (turnId) => {
  const probe = window.__convProbe;
  const turn = turnId ? document.querySelector(`.pi-turn[data-message-id="${turnId}"]`) : null;
  const assistant = turn?.querySelector('.message.assistant');
  const events = probe.events.filter((e) => e.turnId === turnId);
  const starts = events.filter((e) => e.type === 'animationstart');
  const key = (e) => e.name + '|' + e.target + '|' + e.pseudo;
  const unique = new Set(starts.map(key));
  const assistantStarts = starts.filter((e) => e.assistant);
  const animationNameOf = (el) => (el ? getComputedStyle(el).animationName : null);
  const nodeAnimations = (el) => (el ? [...new Set(el.getAnimations().map((a) => a.animationName))] : []);
  return {
    turnFound: !!turn,
    assistantFound: !!assistant,
    animationName: {
      turn: animationNameOf(turn),
      assistant: animationNameOf(assistant),
      markdown: animationNameOf(assistant?.querySelector('.pi-markdown')),
    },
    animationsStillAttached: { turn: nodeAnimations(turn), assistant: nodeAnimations(assistant) },
    starts: {
      total: starts.length,
      onAssistantSubtree: assistantStarts.length,
      unique: unique.size,
      repeated: starts.length - unique.size,
      names: [...new Set(starts.map((e) => e.name))],
    },
    events: events.slice(0, 80),
  };
};

// ---------------------------------------------------------------- 驱动

async function visibleFirst(locator) {
  const shown = locator.and(locator.page().locator(':visible'));
  return (await shown.count()) ? shown.first() : null;
}
async function bottomNavBar(page) {
  const bar = page.locator('nav.mobile-bottom-nav');
  if (!(await bar.count())) return null;
  const visible = await bar.first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  });
  return visible ? bar.first() : null;
}
async function reachAssistant(page) {
  const spec = { id: 'pi' };
  await page.locator('.workspace').waitFor({ state: 'visible', timeout: 20000 });
  if (await page.evaluate(pageLanded, spec)) return;
  const bar = await bottomNavBar(page);
  if (bar) await bar.getByRole('button', { name: '助手', exact: true }).click();
  else await page.locator('aside.sidebar').getByRole('button', { name: /^智能助手/ }).click();
}

// 通过 Personal Agent 入口进入旧管家，保留窄屏底部导航与抽屉路径覆盖。
async function openSuperAgent(page) {
  if (await page.evaluate(pageLanded, SUPERAGENT_PAGE)) return { path: 'landing' };
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).visibility !== 'hidden' && r.width > 0 && r.right > 0 && r.left >= 0;
  });
  let via = null;
  let directDone = false;
  if (!onScreen) {
    const bar = await bottomNavBar(page);
    const tab = bar ? await visibleFirst(bar.getByRole('button', { name: /^星屿(?:，|$)/ })) : null;
    if (tab) {
      await tab.click();
      via = 'bottom-nav';
      directDone = true;
    } else {
      let opened = false;
      const more = bar ? await visibleFirst(bar.getByRole('button', { name: /^更多/ })) : null;
      if (more) {
        await more.click();
        via = 'more';
        opened = true;
      }
      if (!opened) {
        const hamburger = await visibleFirst(page.getByRole('button', { name: '打开导航', exact: true }));
        if (!hamburger) throw navMissing('没有可见的底部导航 Personal Agent 标签，也没有可见的「打开导航」按钮');
        await hamburger.click();
        via = 'hamburger';
        opened = true;
      }
      await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
    }
  }
  if (!directDone) {
    const entry = await visibleFirst(sidebar.getByRole('button', { name: /^星屿(?:，|$)/ }));
    if (!entry) throw navMissing('侧栏里没有可见的 Personal Agent 入口');
    await entry.click();
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  }
  const conversation = page.locator('.pa-conversation');
  await openPaSettings(conversation);
  await conversation.getByRole('button', { name: '周期计划与简报', exact: true }).click();
  await page.waitForFunction(pageLanded, SUPERAGENT_PAGE, { timeout: 15000 });
  return { path: onScreen ? 'sidebar' : directDone ? 'bottom-nav' : 'drawer', via };
}
// 等页面首批请求全部返回、有限时长的过渡动画结束。常驻的长轮询/流式请求在 1.2 秒后不再等待。
// 与壳层脚本不同，这里不重置窗口滚动位置，截图前的定位由各场景自己决定。
async function settle(page, tracker) {
  const started = Date.now();
  let quietSince = 0;
  await page.waitForTimeout(150);
  while (Date.now() - started < 2500) {
    if (tracker.recentPending() > 0) quietSince = 0;
    else {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 350) break;
    }
    await page.waitForTimeout(50);
  }
  await page
    .waitForFunction(
      () =>
        document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
      null,
      { timeout: 1500 },
    )
    .catch(() => {});
}
// 切换到指定对话：改写注入脚本里的目标对话后重新载入。注入脚本会把「上次打开的对话」和统一对话树的选择
// 都指向目标对话，页面启动后直接恢复到该对话，不依赖侧栏布局。
async function openConversation(page, conversationId) {
  await page.evaluate((id) => sessionStorage.setItem('astral.conv.target', id), conversationId);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await reachAssistant(page);
  await page.waitForFunction(pageLanded, { id: 'pi' }, { timeout: 20000 }).catch((error) => {
    throw new Error('重新载入后助手页没有就绪：' + firstLine(error));
  });
}
async function waitUntil(probe, timeout, label) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error('等待超时：' + label);
}

// 一张截图：先定位、等稳定，再度量并截图；期间的事件记在这张截图名下。
async function capture(page, tracker, base, scenario, name, position, extra = {}) {
  const spec = SCENARIOS.find((s) => s.id === scenario);
  const record = blankRecord(base, {
    scenario,
    label: spec.label,
    capture: name,
    ...extra,
  });
  try {
    // position 是页面内函数，或 [页面内函数, 参数]；页面内函数不能引用模块里的变量。
    await (Array.isArray(position) ? page.evaluate(position[0], position[1]) : page.evaluate(position));
    await settle(page, tracker);
    record.inflightAtCapture = tracker.inflightPaths();
    record.metrics = await page.evaluate(measureConversation, { theme: base.theme, page: spec.page });
    record.status = 'ok';
  } catch (error) {
    record.status = error.name === 'TimeoutError' ? 'timeout' : 'error';
    record.error = firstLine(error);
  }
  record.screenshot = `${scenario}-${name}-${base.width}x${base.height}-${base.theme}.png`;
  // 失败的截图也留下现场，便于判断是白屏还是布局问题。
  await page
    .screenshot({ path: resolve(outputDir, record.screenshot), animations: 'disabled' })
    .catch(() => {
      record.screenshot = null;
    });
  Object.assign(record, tracker.take(scenario));
  runs.push(record);
  return record;
}

// ---------------------------------------------------------------- 启动与合成数据写入

await mkdir(outputDir, { recursive: true });
const dataDir = await mkdtemp(resolve(tmpdir(), 'astral-conversation-ui-'));
const adminToken = 'synthetic-conversation-ui-admin-' + randomBytes(24).toString('hex');
const password = 'Synthetic-' + randomBytes(16).toString('hex');
const username = 'convui' + randomBytes(4).toString('hex');
const distIndexSha256 = sha256(await readFile(resolve(distDir, 'index.html')));
const runs = [];
// 「回到最新」胶囊与已完成管家卡的间距度量，按视口 × 主题组合各记一条。
const jumpLatest = [];
const completedCards = [];
const seeds = { history: {}, approval: {}, superagent: {}, streamConversations: [] };
let owner = null;
let app, browser, front, fatal = null;
let appBase = '';
let securityHeaders = { 'X-Content-Type-Options': 'nosniff' };
// 以合成登录态调用应用接口；token 为空字符串表示不带登录态（设备登记接口）。
async function api(path, input, token = owner?.token) {
  const res = await fetch(appBase + path, {
    method: input ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`${input ? 'POST' : 'GET'} ${path} 返回 ${res.status}：${JSON.stringify(data).slice(0, 300)}`);
  return data;
}
const freePort = () =>
  new Promise((resolvePromise, reject) => {
    const probeServer = createNetServer();
    probeServer.once('error', reject);
    probeServer.listen(0, '127.0.0.1', () => {
      const port = probeServer.address().port;
      probeServer.close(() => resolvePromise(port));
    });
  });
const submission = (id, conversationId, input) => ({
  id,
  conversationId,
  input,
  projectId: null,
  access: 'read',
  thinkingLevel: 'off',
  attachments: [],
  mode: 'queue',
  parentId: null,
  deliveryPreference: 'queue',
});

try {
  const appPort = await freePort();
  app = await createApp({
    token: adminToken,
    dataDir,
    startBriefings: false,
    startInvestmentScheduler: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    notifications: { start: false },
    // 挂起等待答复的任务不能阻塞流式场景的新任务。
    piConcurrency: 4,
    aiConfig: {
      apiKey: '',
      model: 'synthetic-fixture-model',
      fetch: async () => {
        throw new Error('对话页验收不调用模型');
      },
    },
    piConfig,
    superagentDphTransport: dphTransport,
    superagentDphEndpoint: `http://127.0.0.1:${appPort}/api/agent/dsh/app-access`,
    hostAccessUrl: `http://127.0.0.1:${appPort}/api/pi/host-access`,
  });
  await new Promise((r) => app.server.listen(appPort, '127.0.0.1', r));
  appBase = `http://127.0.0.1:${appPort}/api`;
  const bootstrap = await fetch(appBase + '/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
    body: JSON.stringify({ username, displayName: '对话验收', password, adminToken }),
  });
  owner = await bootstrap.json();
  if (!bootstrap.ok) throw new Error('创建合成管理员失败：' + JSON.stringify(owner));
  dphOwnerId.value = owner.user.id;

  // ---- 助手对话历史：每条消息都经真实的提交接口与合成 Pi 流式响应落库。
  const historyId = randomUUID();
  await api('/pi/conversations', { id: historyId, projectId: null });
  seeds.history.conversationId = historyId;
  seeds.history.turns = [];
  for (const turn of HISTORY_TURNS) {
    const id = randomUUID();
    piScripts.set(id, { events: turn.events, hold: false });
    await api('/pi/submissions', submission(id, historyId, turn.input));
    const count = seeds.history.turns.length + 1;
    const saved = await waitUntil(async () => {
      const { turns } = await api(`/pi/conversations/${historyId}`);
      return turns.length >= count ? turns : null;
    }, 20000, `历史对话第 ${count} 条回复落库`);
    seeds.history.turns.push(id);
    seeds.history.saved = saved.map((t) => ({
      id: t.id,
      timelineItems: t.timeline?.length ?? 0,
      failedSteps: (t.timeline || []).filter((item) => item.kind === 'tool' && item.status === 'error').length,
      artifacts: t.artifacts?.length ?? 0,
      codeBlocks: ((t.output || '').match(/```/g) || []).length / 2,
    }));
  }

  // ---- 权限审批：流保持打开，两条请求一直等待处理。
  // 对话目录只收录已有落库轮次的对话；一个只挂着进行中任务的对话刷新后会被「恢复上次对话」的逻辑切走，
  // 所以先写入一轮已完成的问答，再提交需要授权的任务。
  const approvalConversation = randomUUID();
  await api('/pi/conversations', { id: approvalConversation, projectId: null });
  const approvalHistoryId = randomUUID();
  piScripts.set(approvalHistoryId, {
    hold: false,
    events: [
      { delay: 0, event: { type: 'response_start' } },
      ...streamText('安装检查通常分三步：核对依赖版本、运行安装脚本、验证入口文件可执行。需要我现在对当前项目执行一遍吗？', 24, 60),
      usage(210, 64, 300),
      {
        delay: 0,
        event: {
          type: 'done',
          output: '安装检查通常分三步：核对依赖版本、运行安装脚本、验证入口文件可执行。需要我现在对当前项目执行一遍吗？',
          tools: [],
        },
      },
    ],
  });
  await api(
    '/pi/submissions',
    submission(approvalHistoryId, approvalConversation, '安装检查一般包含哪些步骤？'),
  );
  await waitUntil(
    async () => (await api(`/pi/conversations/${approvalConversation}`)).turns.length >= 1,
    20000,
    '权限审批对话的首轮问答落库',
  );
  const approvalTaskId = randomUUID();
  // 三条待处理请求：确认式授权、提问式请求，以及合成 Pi 经真实通道申请的宿主命令授权。
  piScripts.set(approvalTaskId, { events: APPROVAL_EVENTS, hold: true, hostAccess: true });
  await api('/pi/submissions', submission(approvalTaskId, approvalConversation, APPROVAL_INPUT));
  let approvalTask;
  try {
    approvalTask = await waitUntil(async () => {
      const task = (await api('/pi/tasks')).tasks.find((t) => t.id === approvalTaskId);
      const access = (task?.uiRequests || []).some((r) => r.id.startsWith('access:') && r.status === 'pending');
      return task?.status === 'running' && (task.uiRequests?.length || 0) >= 3 && access ? task : null;
    }, 20000, '权限请求（含宿主命令授权）进入等待状态');
  } catch (error) {
    throw new Error(`${error.message}（宿主授权申请：${hostAccessStates.join('；') || '未发起'}）`);
  }
  seeds.approval = {
    conversationId: approvalConversation,
    taskId: approvalTaskId,
    status: approvalTask.status,
    uiRequests: approvalTask.uiRequests.map((r) => ({
      id: r.id,
      method: r.method,
      source: r.source || null,
      status: r.status,
    })),
  };

  // ---- SuperAgent：进行中（带步骤）、已完成、失败走合成 DPH；排队态用应用台账；待授权走合成电脑配对。
  const tasks = {};
  for (const script of Object.values(DPH_TASKS)) {
    const { task } = await api(
      '/superagent/tasks',
      { id: randomUUID(), title: script.title, input: script.input, runtime: 'DPH' },
      owner.token,
    );
    tasks[Object.keys(DPH_TASKS).find((key) => DPH_TASKS[key] === script)] = await waitUntil(async () => {
      const current = (await api(`/superagent/tasks/${task.id}`)).task;
      return current.status === script.status && current.origin === 'dph' ? current : null;
    }, 20000, `管家任务「${script.title}」进入 ${script.status}`);
  }
  // 经接口创建的任务会被立刻派发；排队态只能直接写入应用自身的任务台账。
  const queuedId = randomUUID();
  createSuperAgent(app.store.db).create(owner.user.id, {
    id: queuedId,
    title: QUEUED_TASK.title,
    input: QUEUED_TASK.input,
    runtime: 'Pi',
  });
  tasks.queued = createSuperAgent(app.store.db).report(owner.user.id, queuedId, {
    status: 'queued',
    revision: 1,
    progress: 0,
    report: '已排队，等待前序任务结束后开始归档。',
  });
  const pairing = await api('/relay/pairing', {}, owner.token);
  const device = await api(
    '/relay/device/enroll',
    { code: pairing.code, name: '合成验收 Mac', platform: 'darwin', rootLabel: 'fixture', allowWrite: true },
    '',
  );
  const computerProjectId = randomUUID();
  await api(
    '/relay/device/workspace/announce',
    {
      version: 2,
      projects: [{ id: computerProjectId, name: '演示工作项目', allowWrite: true, allowExecute: true }],
      capabilities: ['cancellation', 'conversation_handoff_v1'],
    },
    device.token,
  );
  const computerTaskId = randomUUID();
  await api(
    '/superagent/computer/tasks',
    {
      id: computerTaskId,
      title: APPROVAL_TASK.title,
      input: APPROVAL_TASK.input,
      deviceId: device.deviceId,
      projectId: computerProjectId,
      access: 'edit',
      execute: true,
    },
    owner.token,
  );
  tasks.approval = await waitUntil(async () => {
    const current = (await api(`/superagent/tasks/${computerTaskId}`)).task;
    return current.status === 'waiting_user' && current.authorizationRequest ? current : null;
  }, 20000, '电脑操作进入待授权状态');
  seeds.superagent = {
    tasks: Object.fromEntries(
      Object.entries(tasks).map(([key, task]) => [
        key,
        { id: task.id, status: task.status, origin: task.origin || null, report: (task.report || '').slice(0, 40) },
      ]),
    ),
  };
  // 等进行中任务的第三步出现，管家页首屏就能显示内联步骤条。
  await sleep(2800);
  seeds.superagent.dphRecords = Object.fromEntries([...dphSessions].map(([id, s]) => [id, s.records.length]));
  const chatRows = buildChatRows(tasks);

  // 应用固定从 <仓库>/dist 提供静态页面，这里前置一个本地静态服务来提供指定构建目录，
  // 其余请求原样转给应用；静态响应沿用应用自己的安全头。
  const probe = await fetch(`http://127.0.0.1:${appPort}/`, { method: 'HEAD' });
  for (const name of ['x-content-type-options', 'referrer-policy', 'content-security-policy'])
    if (probe.headers.get(name))
      securityHeaders[name.replace(/(^|-)([a-z])/g, (m, dash, char) => char.toUpperCase())] = probe.headers.get(name);
  const distRoot = resolve(distDir);
  const proxy = (req, res) => {
    const upstream = httpRequest(
      { host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  };
  front = createHttpServer(async (req, res) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.url.startsWith('/api/')) return proxy(req, res);
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    let file = resolve(distRoot, '.' + pathname);
    if (file !== distRoot && !file.startsWith(distRoot + sep)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
    } catch {
      if (extname(file)) {
        res.writeHead(404);
        return res.end();
      }
      file = resolve(distRoot, 'index.html');
    }
    try {
      const bytes = await readFile(file);
      res.writeHead(200, {
        ...securityHeaders,
        'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + front.address().port;

  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const { width, height, theme } of combos) {
    // 每个组合一个独立的对话，供流式场景真实发送消息。与权限审批对话同理，先写入一轮已完成的问答，
    // 否则重新载入时会被「恢复上次对话」的逻辑切到别的对话。
    const streamConversationId = randomUUID();
    await api('/pi/conversations', { id: streamConversationId, projectId: null });
    const streamHistoryId = randomUUID();
    piScripts.set(streamHistoryId, {
      hold: false,
      events: [
        { delay: 0, event: { type: 'response_start' } },
        { delay: 0, event: { type: 'text_delta', delta: '单元测试用来验证最小的一段行为是否符合预期，运行快、失败时定位明确。' } },
        { delay: 0, event: { type: 'done', output: '单元测试用来验证最小的一段行为是否符合预期，运行快、失败时定位明确。', tools: [] } },
      ],
    });
    await api('/pi/submissions', submission(streamHistoryId, streamConversationId, '用一句话说明什么是单元测试'));
    await waitUntil(
      async () => (await api(`/pi/conversations/${streamConversationId}`)).turns.length >= 1,
      20000,
      '流式对话的首轮问答落库',
    );
    seeds.streamConversations.push(streamConversationId);
    const base = { width, height, theme, server };
    let pageRef = null;
    const recorded = new Set();
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
    });
    // 每个场景一个事件桶；tracker.page 决定新事件记到哪个场景，take 取走并清空，inflight 记录在途的本机请求。
    const buckets = Object.fromEntries(SCENARIOS.map((s) => [s.id, freshBucket()]));
    const inflight = new Map();
    const tracker = {
      page: SCENARIOS[0].id,
      // 发起不足 1.2 秒且尚未完成的请求；常驻的长轮询请求超过 1.2 秒后不再阻止稳定判定。
      recentPending: () => [...inflight.values()].filter((t) => Date.now() - t < 1200).length,
      inflightPaths: () => [...inflight.keys()].map((url) => new URL(url).pathname),
      current: () => buckets[tracker.page],
      take: (id) => {
        const copy = {
          ...buckets[id],
          ...Object.fromEntries(EVENT_KEYS.map((key) => [key, [...buckets[id][key]]])),
        };
        buckets[id] = freshBucket();
        return copy;
      },
    };
    try {
      await context.addInitScript(
        ({ account, theme, chatRows, target }) => {
          if (location.origin !== account.server) return;
          sessionStorage.setItem('astral.account', JSON.stringify(account));
          localStorage.setItem('astral.appearance', theme);
          localStorage.setItem('astral.appearanceMode', theme);
          // 助手页按「上次打开的对话」恢复：首次载入用预置的历史对话，之后切换对话时改写 sessionStorage 里的目标。
          const wanted = sessionStorage.getItem('astral.conv.target') || target;
          sessionStorage.setItem('astral.conv.target', wanted);
          let url = '';
          try {
            url = JSON.parse(localStorage.getItem('astral.settings') || '{}').url || '';
          } catch {}
          localStorage.setItem(`astral.pi.last:${typeof url === 'string' ? url : ''}:${account.user.id}`, wanted);
          // 统一对话树的选择优先于「上次打开的对话」：页面启动时会按它重新打开对话，所以一并改写。
          const server = typeof url === 'string' && url ? url.replace(/\/$/, '') : location.origin;
          localStorage.setItem(
            'astral.assistant.unified:' + JSON.stringify([server, account.user.id]),
            JSON.stringify({ origin: 'server', nativeId: wanted }),
          );
          // 管家页的用户消息与回执保存在浏览器本地，按真实页面写入的格式预置。
          const scope =
            encodeURIComponent(location.origin) + ':' + (account.user.role === 'owner' ? 'legacy' : account.user.id);
          localStorage.setItem('astral.superagent.chat:' + scope, JSON.stringify(chatRows));
        },
        { account: { ...owner, server }, theme, chatRows, target: seeds.history.conversationId },
      );
      context.on('request', (r) => {
        const raw = r.url();
        if (!/^https?:/.test(raw)) return;
        const url = new URL(raw);
        if (url.origin !== server) {
          tracker.current().externalRequests.push({ url: raw, type: r.resourceType() });
          return;
        }
        inflight.set(raw, Date.now());
        if (url.pathname.startsWith('/api/')) tracker.current().apiRequests++;
      });
      const done = (r) => inflight.delete(r.url());
      context.on('requestfinished', done);
      context.on('requestfailed', (r) => {
        done(r);
        const error = r.failure()?.errorText || 'unknown';
        // 页面卸载时被应用主动中止的请求属于正常现象，只计数。
        if (error === 'net::ERR_ABORTED') tracker.current().abortedRequests++;
        else tracker.current().requestFailures.push({ path: new URL(r.url()).pathname, error });
      });
      context.on('response', (r) => {
        if (r.status() >= 400)
          tracker.current().httpErrors.push({ status: r.status(), method: r.request().method(), path: new URL(r.url()).pathname });
      });
      const page = await context.newPage();
      pageRef = page;
      page.setDefaultTimeout(15000);
      page.setDefaultNavigationTimeout(30000);
      page.on('pageerror', (e) => tracker.current().pageErrors.push({ message: e.message }));
      // 页面或浏览器意外退出时留下原因，便于区分「页面崩溃」与「脚本主动关闭」。
      page.on('crash', () => tracker.current().pageErrors.push({ message: '[诊断] 页面渲染进程崩溃' }));
      page.on('close', () => tracker.current().pageErrors.push({ message: '[诊断] 页面被关闭', at: new Date().toISOString() }));
      browser.on('disconnected', () => tracker.current().pageErrors.push({ message: '[诊断] 浏览器连接断开', at: new Date().toISOString() }));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const text = m.text();
        tracker.current().consoleErrors.push({ text, resource: /^Failed to load resource/.test(text) });
      });
      await page.goto(server + '/', { waitUntil: 'domcontentloaded' });
      await reachAssistant(page);
      await page.waitForFunction(pageLanded, { id: 'pi' }, { timeout: 20000 });
      await page.waitForFunction(
        (count) => document.querySelectorAll('.pi-turn').length >= count,
        seeds.history.turns.length,
        { timeout: 20000 },
      );

      // ---- 场景 1：智能助手对话（顶部 / 底部 / 时间线折叠 / 时间线展开）
      tracker.page = 'assistant-history';
      recorded.add('assistant-history');
      await capture(page, tracker, base, 'assistant-history', 'top', scrollToTop);
      await capture(page, tracker, base, 'assistant-history', 'bottom', scrollToBottom);
      await page.evaluate(setTimelineOpen, false);
      await capture(page, tracker, base, 'assistant-history', 'timeline-collapsed', [scrollToFirst, [['details.execution-process', '.exec-timeline'], 'center']], {
        note: '执行过程分组与步骤全部折叠，定位到第一个分组',
      });
      await page.evaluate(setTimelineOpen, true);
      await page.waitForTimeout(150);
      await capture(
        page,
        tracker,
        base,
        'assistant-history',
        'timeline-expanded', [
          scrollToFirst,
          [
            [
              'details.execution-process.has-error',
              '.exec-timeline.has-error',
              'details.execution-process',
              '.exec-timeline',
            ],
            'start',
          ],
        ],
        { note: '执行过程分组与步骤全部展开，定位到含失败步骤的分组' },
      );

      // 「回到最新」悬浮胶囊：向上滚动离开底部后出现，记录它与输入框、内容列的间距。
      {
        const record = await capture(page, tracker, base, 'assistant-history', 'jump-latest', scrollAwayFromBottom, {
          note: '向上滚动离开底部，「回到最新」悬浮胶囊出现',
        });
        const pill = page.getByRole('button', { name: '回到最新', exact: true });
        const entry = { combo: `${base.width}x${base.height}-${base.theme}`, present: await pill.isVisible().catch(() => false) };
        if (entry.present) {
          entry.layout = await page.evaluate(measureJumpLatest);
          await pill.click();
          await page.waitForTimeout(250);
          entry.afterClick = await page.evaluate(() => {
            const scroller = document.querySelector('.pi-messages');
            return {
              pillRemoved: !document.querySelector('button.pi-jump-latest'),
              distanceToBottom: scroller ? Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) : null,
            };
          });
        }
        record.metrics = { ...(record.metrics || {}), jumpLatest: entry };
        jumpLatest.push(entry);
      }

      // ---- 场景 2：权限审批
      tracker.page = 'assistant-approval';
      recorded.add('assistant-approval');
      await openConversation(page, seeds.approval.conversationId);
      await page.waitForFunction(
        (count) => document.querySelectorAll('form.plugin-request, .approval-card').length >= count,
        3,
        { timeout: 20000 },
      );
      await capture(page, tracker, base, 'assistant-approval', 'top', scrollToTop);
      await capture(page, tracker, base, 'assistant-approval', 'approval', [scrollToFirst, [['form.plugin-request', '.approval-card'], 'center']], {
        note: '定位到第一条待处理请求',
      });
      // 宿主命令授权卡：编号以 access: 开头，应渲染为琥珀色（data-tone=warning）。
      await capture(page, tracker, base, 'assistant-approval', 'host-approval', [scrollToFirst, [['form.plugin-request[data-tone="warning"]'], 'center']], {
        note: '定位到宿主命令授权卡（琥珀色）',
      });
      hostApprovalText ??= await page.evaluate(() => {
        const p = document.querySelector('form.plugin-request[data-tone="warning"] > p');
        if (!p) return null;
        const cs = getComputedStyle(p);
        return {
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          textAlign: cs.textAlign,
          whiteSpace: cs.whiteSpace,
          letterSpacing: cs.letterSpacing,
          width: Math.round(p.getBoundingClientRect().width),
          lines: (p.textContent || '').split('\n'),
        };
      });

      // ---- 场景 3：SuperAgent 管家
      tracker.page = 'superagent-tasks';
      recorded.add('superagent-tasks');
      const nav = await openSuperAgent(page);
      await page.waitForFunction(
        (count) => document.querySelectorAll('.superagent-task-status').length >= count,
        4,
        { timeout: 20000 },
      );
      // 进行中任务的内联步骤来自 DPH 执行记录的轮询，稍后才出现。
      await page
        .waitForFunction(
          () => document.querySelectorAll('[data-work-steps-inline] li, [data-work-steps-inline] .work-step').length >= 1,
          null,
          { timeout: 15000 },
        )
        .catch(() => {});
      await capture(page, tracker, base, 'superagent-tasks', 'top', scrollToTop, { nav });
      await capture(page, tracker, base, 'superagent-tasks', 'bottom', scrollToBottom);
      // 已完成的管家卡：「已完成」状态与「查看执行对话」应同排对齐，并记录卡片内边距是否左右一致。
      {
        const entry = { combo: `${base.width}x${base.height}-${base.theme}`, layout: await page.evaluate(measureCompletedCard) };
        if (entry.layout) {
          const card = page.locator('.superagent-chat-bubble:has(.superagent-source-button)').first();
          entry.cardShot = `superagent-tasks-completed-card-${base.width}x${base.height}-${base.theme}.png`;
          await card.screenshot({ path: resolve(outputDir, entry.cardShot), animations: 'disabled' }).catch(() => {
            entry.cardShot = null;
          });
        }
        completedCards.push(entry);
      }
      // 「查看完整过程」展开完整的步骤列表。
      await page.evaluate(() => {
        for (const button of document.querySelectorAll('.superagent-work-action'))
          if ((button.textContent || '').trim() === '查看完整过程') button.click();
      });
      await page.waitForTimeout(200);
      await capture(page, tracker, base, 'superagent-tasks', 'steps-expanded', [scrollToFirst, [['[data-work-steps]', '[data-work-steps-inline]'], 'center']], {
        note: '点击「查看完整过程」后的完整步骤列表',
      });

      // ---- 场景 4：流式输出（真实发送一条消息，观察新回合的动画）
      tracker.page = 'assistant-streaming';
      recorded.add('assistant-streaming');
      await openConversation(page, streamConversationId);
      // 先等预置的首轮问答渲染出来，再记录已有回合，否则首轮会被误认为新出现的回合。
      await page.waitForFunction((count) => document.querySelectorAll('.pi-turn').length >= count, 1, { timeout: 20000 });
      await settle(page, tracker);
      const before = await page.evaluate(() =>
        [...document.querySelectorAll('.pi-turn')].map((n) => n.getAttribute('data-message-id')),
      );
      await page.evaluate(armAnimationProbe);
      const textbox = page.getByRole('textbox', { name: '发送给 Pi 的问题' }).first();
      await textbox.fill(STREAM_INPUT);
      const stream = { conversationId: streamConversationId, input: STREAM_INPUT, samples: [], midStream: null };
      const startedAt = Date.now();
      await textbox.press('Enter');
      let settled = 0;
      while (Date.now() - startedAt < 45000) {
        const state = await page.evaluate(readStreamState, before);
        stream.samples.push({ t: Date.now() - startedAt, ...state });
        if (!stream.midStream && state.turnId && state.streaming && state.textLength >= 24) {
          stream.midStream = `assistant-streaming-mid-stream-${width}x${height}-${theme}.png`;
          await page
            .screenshot({ path: resolve(outputDir, stream.midStream) })
            .catch(() => {
              stream.midStream = null;
            });
          stream.midStreamTextLength = state.textLength;
        }
        settled = state.turnId && !state.streaming && !state.incomplete ? settled + 1 : 0;
        if (settled >= 2) break;
        await page.waitForTimeout(90);
      }
      stream.turnId = stream.samples.at(-1)?.turnId || null;
      stream.completed = settled >= 2;
      stream.animation = stream.turnId ? await page.evaluate(readAnimationResult, stream.turnId) : null;
      if (stream.animation) {
        const firstText = stream.samples.find((s) => s.textLength > 0);
        // 首字出现之后新回合里又触发了多少次 animationstart，用来判断分段更新是否重复触发入场动画。
        stream.animation.starts.afterFirstText = firstText
          ? stream.animation.events.filter((e) => e.type === 'animationstart' && e.at > firstText.now + 30).length
          : null;
      }
      // 没拍到进行中的画面不算失败：是否分段到达由 samples 里的不同文本长度数说明。
      if (stream.midStream)
        runs.push(
          blankRecord(base, {
            scenario: 'assistant-streaming',
            label: '流式输出',
            capture: 'mid-stream',
            status: 'ok',
            screenshot: stream.midStream,
          }),
        );
      await capture(page, tracker, base, 'assistant-streaming', 'settled', scrollToBottom, {
        streaming: stream,
        note: '流式回复结束后的状态',
      });
    } catch (error) {
      // 整个组合失败：还没留下记录的场景都记为错误，并保留失败现场截图。
      let landingShot = null;
      if (pageRef) {
        landingShot = `landing-${width}x${height}-${theme}.png`;
        await pageRef
          .screenshot({ path: resolve(outputDir, landingShot), fullPage: false, animations: 'disabled' })
          .catch(() => {
            landingShot = null;
          });
      }
      const failed = tracker.page;
      const message = firstLine(error);
      const extra = {
        ...tracker.take(failed),
        ...(landingShot ? { screenshot: landingShot, note: '场景执行失败，截图为失败现场' } : {}),
      };
      runs.push(
        blankRecord(base, {
          scenario: failed,
          label: SCENARIOS.find((s) => s.id === failed)?.label ?? failed,
          capture: recorded.has(failed) ? 'failed' : null,
          error: message,
          ...extra,
        }),
      );
      for (const spec of SCENARIOS)
        if (spec.id !== failed && !recorded.has(spec.id))
          runs.push(
            blankRecord(base, {
              scenario: spec.id,
              label: spec.label,
              capture: null,
              error: message,
            }),
          );
    } finally {
      await context.close().catch(() => {});
    }
  }
} catch (error) {
  fatal = firstLine(error) + (error?.stack ? '\n' + String(error.stack).split('\n').slice(1, 4).join('\n') : '');
} finally {
  for (const controller of heldStreams) {
    try {
      controller.close();
    } catch {}
  }
  heldStreams.clear();
  for (const timer of dphTimers) clearTimeout(timer);
  for (const session of dphSessions.values()) session.plugin?.dispose?.();
  await browser?.close().catch(() => {});
  for (const server of [front, app?.server])
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r)).catch(() => {});
    }
  await rm(dataDir, { recursive: true, force: true });
}
if (fatal) setupFailure('运行阶段失败：' + fatal);

// ---------------------------------------------------------------- 汇总

// 只取稳定的几何与计数参与摘要，文字内容、时间等易变字段不计入。
function stableOf(metrics) {
  if (!metrics) return null;
  const { sidebar, header, topbarActions, connectionPill, bottomNav, pet, overflowX, area, fontAudit, structures, taskStatuses, approvals } = metrics;
  return {
    overflowX,
    innerWidth: metrics.viewport.innerWidth,
    innerHeight: metrics.viewport.innerHeight,
    scrollWidth: metrics.viewport.scrollWidth,
    area: area && { selector: area.selector, scrollHeight: area.scrollHeight, clientHeight: area.clientHeight },
    font: fontAudit && {
      min: fontAudit.all.min,
      small: fontAudit.all.small,
      histogram: fontAudit.all.histogram,
      scopes: Object.fromEntries(
        Object.entries(fontAudit)
          .filter(([key]) => key !== 'all')
          .map(([key, value]) => [key, { count: value.count, min: value.min, small: value.small }]),
      ),
    },
    structures,
    taskStatuses,
    approvals: (approvals || []).map((a) => ({
      selector: a.selector,
      tone: a.tone,
      borderColor: a.borderColor,
      backgroundColor: a.backgroundColor,
      borderRadius: a.borderRadius,
    })),
    sidebar: sidebar && { width: sidebar.width, visible: sidebar.visible },
    header: header && { selector: header.selector, height: header.height, y: header.y },
    topbarActions: topbarActions.rect && {
      x: topbarActions.rect.x,
      right: topbarActions.rect.right,
      centerY: topbarActions.rect.centerY,
      height: topbarActions.rect.height,
    },
    connectionPill: connectionPill.rect && connectionPill.rect.right,
    bottomNav: bottomNav && { height: bottomNav.rect.height, labels: bottomNav.labels },
    pet: pet && { rect: pet.rect, zIndex: pet.zIndex, position: pet.position, intersects: pet.intersectsClickable?.count ?? null },
  };
}
const digestOf = (record) => sha256(JSON.stringify([record.status, stableOf(record.metrics), record.error ?? null]));

// 把 rgb()/rgba()/color(srgb …) 转成色相，用来客观判断审批容器是不是琥珀色（色相 30°–55° 且饱和度不低于 0.35）。
function colorSummary(color) {
  // Chrome 对部分颜色返回 color(srgb r g b)（分量 0–1），先换成 rgb()。
  const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ [\d.]+)?\)$/.exec(color || '');
  const rgbText = srgb ? `rgb(${srgb.slice(1, 4).map((v) => Math.round(Number(v) * 255)).join(', ')})` : color;
  const m = /^rgba?\(([^)]+)\)$/.exec(rgbText || '');
  if (!m) return { color, parsed: false, amberish: false };
  const [r, g, b, a = 1] = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
  if (!(a > 0.05) || r + g + b === 0) return { color, parsed: true, transparent: true, amberish: false };
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let hue = 0;
  if (d) {
    if (max === r) hue = ((g - b) / d) % 6;
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue = Math.round(hue * 60);
    if (hue < 0) hue += 360;
  }
  const saturation = Math.round((max ? d / max : 0) * 100) / 100;
  return { color, parsed: true, hue, saturation, alpha: a, amberish: hue >= 30 && hue <= 55 && saturation >= 0.35 };
}
const amberFlag = (style) => (style.parsed ? style.amberish : null);

function summarize(results) {
  const list = results.runs;
  const count = (key, filter = () => true) => list.reduce((n, r) => n + r[key].filter(filter).length, 0);
  const label = (r) => `${r.width}x${r.height}/${r.theme}/${r.scenario}${r.capture ? '/' + r.capture : ''}`;
  const httpGroups = new Map();
  for (const r of list)
    for (const h of r.httpErrors) {
      const key = h.status + ' ' + h.method + ' ' + h.path;
      httpGroups.set(key, (httpGroups.get(key) || 0) + 1);
    }
  const range = (values) => {
    const numbers = values.filter((v) => v !== null && v !== undefined && v !== '');
    return numbers.length ? { min: Math.min(...numbers), max: Math.max(...numbers) } : null;
  };
  const scenarioSummary = {};
  for (const spec of SCENARIOS) {
    const primary = list.filter((r) => r.scenario === spec.id && r.capture === spec.primary && r.metrics);
    const all = list.filter((r) => r.scenario === spec.id);
    const metrics = primary.map((r) => r.metrics);
    const mergeStructures = () => {
      const merged = {};
      for (const m of metrics)
        for (const [key, value] of Object.entries(m.structures || {})) {
          const current = (merged[key] ||= { total: 0, rendered: 0, bySelector: {} });
          current.total = Math.max(current.total, value.total);
          current.rendered = Math.max(current.rendered, value.rendered);
          for (const [selector, n] of Object.entries(value.bySelector))
            current.bySelector[selector] = Math.max(current.bySelector[selector] || 0, n);
        }
      return merged;
    };
    const approvalStyles = new Map();
    for (const m of metrics)
      for (const a of m.approvals) {
        const key = [a.selector, a.tone ?? '', a.borderColor, a.backgroundColor, a.borderRadius].join(' | ');
        approvalStyles.set(key, (approvalStyles.get(key) || 0) + 1);
      }
    const fonts = metrics.map((m) => m.fontAudit?.all).filter(Boolean);
    const scope = (name) => ({
      count: range(metrics.map((m) => m.fontAudit?.[name]?.count)),
      min: range(metrics.map((m) => m.fontAudit?.[name]?.min)),
      small: range(metrics.map((m) => m.fontAudit?.[name]?.small)),
    });
    scenarioSummary[spec.id] = {
      label: spec.label,
      captures: all.length,
      ok: all.filter((r) => r.status === 'ok').length,
      errors: all.filter((r) => r.status !== 'ok').map((r) => label(r) + '：' + r.error),
      overflowX: all.filter((r) => r.metrics?.overflowX).map(label),
      minFont: range(fonts.map((f) => f.min)),
      smallText: range(fonts.map((f) => f.small)),
      fontHistogram: fonts.reduce((hist, f) => {
        for (const [size, n] of Object.entries(f.histogram)) hist[size] = Math.max(hist[size] || 0, n);
        return hist;
      }, {}),
      scopeFonts: Object.fromEntries(['executionProcess', 'approval', 'workCard', 'inlineSteps'].map((name) => [name, scope(name)])),
      structures: mergeStructures(),
      taskStatuses: metrics.map((m) => m.taskStatuses).find((s) => Object.keys(s).length) || {},
      approvals: [...approvalStyles].map(([key, n]) => {
        const [selector, tone, borderColor, backgroundColor, borderRadius] = key.split(' | ');
        return {
          selector,
          tone: tone || null,
          count: n,
          border: colorSummary(borderColor),
          background: colorSummary(backgroundColor),
          borderRadius,
        };
      }),
      headerSelector: [...new Set(metrics.map((m) => m.header?.selector).filter(Boolean))],
      headerHeight: range(metrics.map((m) => m.header?.height)),
      topbarActionsRight: range(metrics.map((m) => m.topbarActions?.rect?.right)),
      topbarActionsCenterY: range(metrics.map((m) => m.topbarActions?.rect?.centerY)),
      connectionPillRight: range(metrics.map((m) => m.connectionPill?.rect?.right)),
      pet: {
        rect: metrics.find((m) => m.pet?.rect?.visible)?.pet.rect ?? null,
        zIndex: [...new Set(metrics.map((m) => m.pet?.zIndex).filter((v) => v !== null && v !== undefined))],
        intersections: primary.reduce((n, r) => n + (r.metrics.pet?.intersectsClickable?.count || 0), 0),
        intersecting: primary
          .filter((r) => r.metrics.pet?.intersectsClickable?.count)
          .map((r) => ({
            combo: `${r.width}x${r.height}/${r.theme}`,
            count: r.metrics.pet.intersectsClickable.count,
            elements: r.metrics.pet.intersectsClickable.elements.map((e) => e.label || e.className || e.tag).slice(0, 4),
          })),
      },
    };
  }
  const streaming = list
    .filter((r) => r.streaming)
    .map((r) => ({
      combo: `${r.width}x${r.height}/${r.theme}`,
      completed: r.streaming.completed,
      samples: r.streaming.samples.length,
      distinctTextLengths: new Set(r.streaming.samples.map((s) => s.textLength)).size,
      animationName: r.streaming.animation?.animationName ?? null,
      starts: r.streaming.animation?.starts ?? null,
    }));
  const problems = {
    pageErrors: count('pageErrors'),
    consoleErrors: count('consoleErrors', (c) => !c.resource),
    externalRequests: count('externalRequests'),
    http5xx: count('httpErrors', (h) => h.status >= 500),
    overflowX: list.filter((r) => r.metrics?.overflowX).map(label),
    failedCaptures: list.filter((r) => r.status !== 'ok').map(label),
    streamNotCompleted: streaming.filter((s) => !s.completed).map((s) => s.combo),
    blockedFetches: blockedFetches.length,
  };
  return {
    combos: results.combos.length,
    captures: list.filter((r) => r.capture).length,
    screenshots: list.filter((r) => r.screenshot).length,
    ok: list.filter((r) => r.status === 'ok').length,
    errors: list.filter((r) => r.status !== 'ok').length,
    pageErrors: count('pageErrors'),
    consoleErrors: problems.consoleErrors,
    resourceLoadErrors: count('consoleErrors', (c) => c.resource),
    externalRequests: count('externalRequests'),
    httpErrors: count('httpErrors'),
    httpErrorGroups: [...httpGroups].sort().map(([key, n]) => ({ key, count: n })),
    requestFailures: count('requestFailures'),
    abortedRequests: list.reduce((n, r) => n + r.abortedRequests, 0),
    blockedFetches,
    scenarios: scenarioSummary,
    streaming,
    problems,
    digest: sha256(JSON.stringify(list.map((r) => [r.width, r.height, r.theme, r.scenario, r.capture, r.digest]))),
  };
}

function writeGallery(results) {
  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const isPrimary = (r) => r.capture === SCENARIOS.find((s) => s.id === r.scenario)?.primary;
  let html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>对话页验收截图</title><style>' +
    'body{margin:24px;font:14px/1.5 -apple-system,system-ui,sans-serif;color:#1f2933;background:#f7f8fa}' +
    'h1{font-size:22px}h2{margin-top:40px}h3{margin:16px 0 8px}h4{margin:12px 0 6px}' +
    '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}' +
    'figure{margin:0;background:#fff;border:1px solid #d9dee5;border-radius:8px;padding:8px}' +
    'img{display:block;max-width:100%;max-height:420px;margin:auto;border:1px solid #e5e8ec}' +
    'figcaption{margin-top:6px;word-break:break-all}.bad{color:#b42318}.ok{color:#067647}' +
    'table{border-collapse:collapse}td,th{border:1px solid #d9dee5;padding:4px 8px;text-align:left;vertical-align:top}' +
    'code{font-size:12px}' +
    '</style></head><body><h1>对话页验收截图</h1>' +
    `<p>dist：${esc(results.dist)}<br>index.html SHA-256：${esc(results.distIndexSha256)}<br>应用源码：${esc(results.appRoot)}<br>生成时间：${esc(results.generatedAt)}</p>` +
    `<p>${esc(results.notes.method)}</p>` +
    '<p><a href="results.json">results.json</a></p>';
  const sizes = [...new Map(results.combos.map((c) => [`${c.width}x${c.height}`, c])).values()];
  for (const { width, height } of sizes) {
    html += `<h2>${width}×${height}</h2>`;
    for (const theme of THEMES) {
      if (!results.combos.some((c) => c.width === width && c.height === height && c.theme === theme)) continue;
      html += `<h3>${theme === 'light' ? '浅色' : '深色'}</h3>`;
      for (const spec of SCENARIOS) {
        html += `<h4>${esc(spec.label)}（${spec.id}）</h4><div class="grid">`;
        for (const r of results.runs.filter(
          (x) => x.width === width && x.height === height && x.theme === theme && x.scenario === spec.id,
        )) {
          const issues = [];
          if (r.status !== 'ok') issues.push(r.status + (r.error ? '：' + r.error : ''));
          if (r.metrics?.overflowX) issues.push('横向溢出');
          if (r.pageErrors.length) issues.push(`脚本异常 ${r.pageErrors.length}`);
          const consoleErrors = r.consoleErrors.filter((c) => !c.resource).length;
          if (consoleErrors) issues.push(`控制台错误 ${consoleErrors}`);
          if (r.externalRequests.length) issues.push(`外部请求 ${r.externalRequests.length}`);
          if (r.httpErrors.length) issues.push('HTTP ' + [...new Set(r.httpErrors.map((h) => h.status))].join('/'));
          if (r.metrics?.pet?.intersectsClickable?.count)
            issues.push('桌宠遮挡控件 ' + r.metrics.pet.intersectsClickable.count);
          const font = r.metrics?.fontAudit?.all;
          const caption = font ? `最小字号 ${font.min ?? '-'}px，小于 12px 的元素 ${font.small}/${font.count}` : '';
          const image = r.screenshot
            ? `<a href="${esc(r.screenshot)}"><img src="${esc(r.screenshot)}" loading="lazy" alt="${esc(spec.label)}"></a>`
            : '<div style="height:120px;color:#98a2b3">无截图</div>';
          html +=
            `<figure>${image}<figcaption>${esc(r.capture || '（未完成）')}<br>${caption}<br>` +
            `${issues.length ? `<span class="bad">${esc(issues.join(' · '))}</span>` : '<span class="ok">正常</span>'}</figcaption></figure>`;
        }
        html += '</div>';
      }
    }
  }
  html +=
    '<h2>对话区字号</h2><table><tr><th>视口</th><th>主题</th><th>场景 / 截图</th><th>最小字号</th><th>小于 12px 的元素</th><th>执行过程内：最小 / 小于 12px</th><th>审批容器内：最小 / 小于 12px</th><th>工作卡内：最小 / 小于 12px</th><th>内联步骤内：最小 / 小于 12px</th></tr>';
  for (const r of results.runs)
    if (r.metrics?.fontAudit) {
      const cell = (name) => {
        const s = r.metrics.fontAudit[name];
        return s && s.count ? `${s.min ?? '-'}px / ${s.small}` : '无元素';
      };
      html +=
        `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${esc(r.scenario)}/${esc(r.capture || '')}</td>` +
        `<td>${r.metrics.fontAudit.all.min ?? '-'}</td><td>${r.metrics.fontAudit.all.small}</td>` +
        `<td>${cell('executionProcess')}</td><td>${cell('approval')}</td><td>${cell('workCard')}</td><td>${cell('inlineSteps')}</td></tr>`;
    }
  html +=
    '</table><h2>关键结构</h2><table><tr><th>视口</th><th>主题</th><th>场景 / 截图</th><th>执行过程容器（含失败）</th><th>步骤</th><th>代码块</th><th>权限请求</th><th>工作卡（新类名 / 旧类名）</th><th>内联步骤容器 / 条目</th><th>文件产出卡片</th></tr>';
  for (const r of results.runs)
    if (r.metrics?.structures) {
      const s = r.metrics.structures;
      const n = (g) => `${g.total}（渲染 ${g.rendered}）`;
      html +=
        `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${esc(r.scenario)}/${esc(r.capture || '')}</td>` +
        `<td>${n(s.executionProcess)} / ${n(s.executionProcessWithError)}</td><td>${n(s.steps)}</td><td>${n(s.codeBlocks)}</td>` +
        `<td>${n(s.permissionRequests)}</td><td>${n(s.workCards)} / ${n(s.workCardsLegacy)}</td>` +
        `<td>${n(s.inlineSteps)} / ${n(s.inlineStepItems)}</td><td>${n(s.artifactCards)}</td></tr>`;
    }
  html +=
    '</table><h2>审批容器样式</h2><table><tr><th>视口</th><th>主题</th><th>场景 / 截图</th><th>选择器</th><th>data-tone</th><th>边框色</th><th>背景色</th><th>圆角</th><th>琥珀色（边框 / 背景）</th></tr>';
  for (const r of results.runs)
    for (const [index, a] of (r.metrics?.approvals || []).entries()) {
      html +=
        `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${esc(r.scenario)}/${esc(r.capture || '')} #${index + 1}</td><td><code>${esc(a.selector)}</code></td><td>${esc(a.tone ?? '-')}</td>` +
        `<td>${esc(a.borderColor)}</td><td>${esc(a.backgroundColor)}</td><td>${esc(a.borderRadius)}</td>` +
        `<td>${colorSummary(a.borderColor).amberish} / ${colorSummary(a.backgroundColor).amberish}</td></tr>`;
    }
  html +=
    '</table><h2>壳层与桌宠</h2><table><tr><th>视口</th><th>主题</th><th>场景</th><th>头部高</th><th>右侧控件簇：右边缘 / 垂直中心 / 高</th><th>连接胶囊右边缘</th><th>桌宠矩形（x, y, 宽×高）</th><th>桌宠层级</th><th>与可点击控件相交</th></tr>';
  for (const r of results.runs.filter((x) => x.metrics && isPrimary(x))) {
    const a = r.metrics.topbarActions?.rect;
    const pet = r.metrics.pet;
    html +=
      `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${esc(r.scenario)}</td><td>${r.metrics.header?.height ?? '-'}</td>` +
      `<td>${a ? `${a.right} / ${a.centerY} / ${a.height}` : '-'}</td><td>${r.metrics.connectionPill?.rect?.right ?? '-'}</td>` +
      `<td>${pet?.rect ? `${pet.rect.x}, ${pet.rect.y}, ${pet.rect.width}×${pet.rect.height}` : '-'}</td><td>${esc(pet?.zIndex ?? '-')}</td><td>${pet?.intersectsClickable?.count ?? 0}</td></tr>`;
  }
  html += '</table>';
  const streamRows = results.runs.filter((r) => r.streaming);
  if (streamRows.length) {
    html +=
      '<h2>流式输出动画</h2><table><tr><th>视口</th><th>主题</th><th>是否完成</th><th>采样数 / 不同文本长度数</th><th>回合节点 animation-name</th><th>助手消息节点 animation-name</th><th>animationstart：新回合内 / 助手子树内 / 重复 / 首字之后</th></tr>';
    for (const r of streamRows) {
      const s = r.streaming.animation?.starts;
      html +=
        `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${r.streaming.completed ? '是' : '否'}</td>` +
        `<td>${r.streaming.samples.length} / ${new Set(r.streaming.samples.map((x) => x.textLength)).size}</td>` +
        `<td><code>${esc(r.streaming.animation?.animationName?.turn || '未找到')}</code></td><td><code>${esc(r.streaming.animation?.animationName?.assistant || '未找到')}</code></td>` +
        `<td>${s ? `${s.total} / ${s.onAssistantSubtree} / ${s.repeated} / ${s.afterFirstText ?? '-'}` : '-'}</td></tr>`;
    }
    html += '</table>';
  }
  html += '</body></html>';
  return writeFile(resolve(outputDir, 'gallery.html'), html);
}

const results = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  execution: '进程内 createApp + 合成管理员 + 合成 Pi / DPH；合成数据经应用接口写入；无头 Chrome 真实打开页面并发送消息，非真机',
  dist: distDir,
  distIndexSha256,
  appRoot,
  clearedEnv,
  combos,
  viewports: VIEWPORTS,
  themes: THEMES,
  scenarios: SCENARIOS,
  seeds,
  piPaths: Object.fromEntries(piPaths),
  piRunRequests: runRequests,
  piUnknownRunRequests: unknownRunRequests,
  hostAccessRequests,
  hostAccessStates,
  runs,
  notes: {
    method:
      '对话历史、权限请求与流式回复都由合成登录态调用 POST /api/pi/submissions 写入，服务端按真实链路调用合成 Pi 的 /run/stream 并落库；' +
      'SuperAgent 任务经 POST /api/superagent/tasks（合成 DPH 传输层）与 /api/superagent/computer/tasks（合成电脑配对）创建，排队态直接写入应用任务台账。' +
      '切换对话的方式是改写「上次打开的对话」（astral.pi.last）与统一对话树的选择（astral.assistant.unified）后重新载入页面，不依赖侧栏布局。' +
      '注意：对话目录只收录已有落库轮次的对话，所以权限审批对话与流式对话都先写入了一轮已完成的问答；' +
      '否则刷新后前端会把没有历史的对话切换到最近的其他对话（PiPage 的恢复回退逻辑）。',
    area:
      '助手页对话区取 .pi-message-content，管家页取 .superagent-conversation（含消息与审批区）；字号审计只统计直接含文字且实际渲染的元素，' +
      '不含仅供读屏的 .sr-only，也不含被折叠 <details> 隐藏的内容（折叠状态另行截图）。',
    animation:
      '流式场景在发送前用捕获阶段的 animationstart / animationend / animationcancel 监听记录页面内全部 CSS 动画，按新出现的助手回合统计；' +
      '是否带入场动画取回合节点与助手消息节点的计算样式 animation-name。',
  },
};
for (const record of results.runs) record.digest = digestOf(record);
results.summary = summarize(results);
// 宿主命令授权：合成 Pi 经真实通道申请的次数与结果，以及琥珀卡是否真的渲染出来。
results.summary.hostApproval = {
  requests: hostAccessRequests,
  states: hostAccessStates,
  text: hostApprovalText,
  rendered: runs.some(
    (r) => r.scenario === 'assistant-approval' && (r.metrics?.approvals || []).some((a) => a.tone === 'warning' && a.selector === 'form.plugin-request'),
  ),
};
const rounded = (value) => (value === null || value === undefined ? null : Math.round(value * 10) / 10);
// 胶囊与输入框的间距、相对内容列的水平偏移；负的间距表示压住了输入框。
function describeJumpLatest(entry) {
  const { combo, present, layout, afterClick } = entry;
  if (!present || !layout) return { combo, present };
  return {
    combo,
    present,
    gapToComposer: layout.composer ? rounded(layout.composer.top - layout.pill.bottom) : null,
    centerOffset: layout.scroller ? rounded(layout.pill.centerX - layout.scroller.centerX) : null,
    insideScroller: layout.scroller ? layout.pill.left >= layout.scroller.left && layout.pill.right <= layout.scroller.right : null,
    insideViewport: layout.pill.left >= 0 && layout.pill.right <= layout.viewport.width && layout.pill.bottom <= layout.viewport.height,
    afterClick,
  };
}
// 状态文字与「查看执行对话」的垂直中心差、水平间距，以及卡片内容到下边缘的留白。
function describeCompletedCard(entry) {
  const { combo, layout, cardShot } = entry;
  if (!layout) return { combo, present: false };
  const { card, meta, status, link, icon, pill } = layout;
  const overlap = (a, b) =>
    a && b ? Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))) : 0;
  return {
    combo,
    present: true,
    cardShot,
    statusText: status?.text ?? null,
    centerDiff: status ? rounded(Math.abs(status.centerY - link.centerY)) : null,
    gapAfterStatus: status ? rounded(link.left - status.right) : null,
    iconCenterDiff: icon ? rounded(Math.abs(icon.centerY - link.centerY)) : null,
    spaceBelowMeta: card && meta ? rounded(card.bottom - meta.bottom) : null,
    cardPadding: card ? { left: card.paddingLeft, bottom: card.paddingBottom } : null,
    fonts: { status: status?.fontSize ?? null, link: link.fontSize },
    // 「回到最新」胶囊此时若仍可见，不应压住「查看执行对话」。
    pillOverlap: pill && Number(pill.opacity) > 0.01 ? { opacity: pill.opacity, areaWithLink: overlap(pill, link), areaWithMeta: overlap(pill, meta) } : null,
    linkTopElement: layout.stack?.[0] ?? null,
  };
}
results.summary.jumpLatest = jumpLatest.map(describeJumpLatest);
results.summary.completedCards = completedCards.map(describeCompletedCard);
// 页面脚本异常、外部请求、HTTP 5xx、横向溢出与场景失败都算问题；个别 4xx 只记录。
const problems = results.summary.problems;
const exitCode =
  problems.pageErrors ||
  problems.consoleErrors ||
  problems.externalRequests ||
  problems.http5xx ||
  problems.overflowX.length ||
  problems.failedCaptures.length ||
  problems.streamNotCompleted.length ||
  problems.blockedFetches
    ? 1
    : 0;
results.exitCode = exitCode;
await writeFile(resolve(outputDir, 'results.json'), JSON.stringify(results, null, 2) + '\n');
await writeGallery(results);
console.log(
  '对话页验收完成：' + results.summary.screenshots + ' 张截图，' + results.summary.ok + '/' + runs.length + ' 个截图记录正常',
);
for (const [id, s] of Object.entries(results.summary.scenarios)) {
  const join = (r) => (r ? `${r.min}–${r.max}` : '无');
  const approval =
    s.approvals.map((a) => `${a.selector} 边框 ${a.border.color} 背景 ${a.background.color} 圆角 ${a.borderRadius}`).join('；') || '无';
  console.log(
    `  ${s.label}：正常 ${s.ok}/${s.captures}；对话区最小字号 ${join(s.minFont)}px（小于 12px 的元素 ${join(s.smallText)}）；审批容器 ${approval}`,
  );
  for (const hit of s.pet.intersecting) console.log(`    桌宠遮挡 ${hit.combo}：${hit.count} 个控件（${hit.elements.join(' / ')}）`);
}
console.log(
  `  脚本异常 ${results.summary.pageErrors + results.summary.consoleErrors}（pageerror ${results.summary.pageErrors}，console.error ${results.summary.consoleErrors}）；外部请求 ${results.summary.externalRequests}；HTTP 4xx/5xx ${results.summary.httpErrors}（5xx ${problems.http5xx}）；横向溢出 ${problems.overflowX.length}；被拒绝的出站请求 ${blockedFetches.length}`,
);
for (const g of results.summary.httpErrorGroups) console.log('  HTTP ' + g.key + ' ×' + g.count);
if (problems.failedCaptures.length) console.log('  失败：' + problems.failedCaptures.join('，'));
if (problems.overflowX.length) console.log('  横向溢出：' + problems.overflowX.join('，'));
for (const s of results.summary.jumpLatest)
  console.log(
    s.present
      ? `  回到最新 ${s.combo}：距输入框 ${s.gapToComposer}px，水平偏移 ${s.centerOffset}px，点击后${s.afterClick?.pillRemoved ? '已回到底部并消失' : '未按预期消失'}`
      : `  回到最新 ${s.combo}：未出现`,
  );
for (const s of results.summary.completedCards)
  console.log(
    s.present
      ? `  已完成管家卡 ${s.combo}：「${s.statusText}」与链接中心差 ${s.centerDiff}px，间距 ${s.gapAfterStatus}px，内容下留白 ${s.spaceBelowMeta}px（卡片左内边距 ${s.cardPadding?.left}）${
          s.pillOverlap ? `；「回到最新」胶囊仍可见，压住链接 ${s.pillOverlap.areaWithLink}` : '；「回到最新」胶囊未压住链接'
        }`
      : `  已完成管家卡 ${s.combo}：页面上没有已完成的管家卡`,
  );
for (const s of results.summary.streaming)
  console.log(
    `  流式 ${s.combo}：完成=${s.completed}，不同文本长度 ${s.distinctTextLengths} 种，回合动画 ${s.animationName?.turn ?? '无'}，animationstart 新回合内 ${s.starts?.total ?? '-'}（助手子树 ${s.starts?.onAssistantSubtree ?? '-'}，重复 ${s.starts?.repeated ?? '-'}，首字之后 ${s.starts?.afterFirstText ?? '-'}）`,
  );
console.log('结果：' + resolve(outputDir, 'results.json') + '，' + resolve(outputDir, 'gallery.html'));
// 末尾打印一行 JSON 汇总，便于其他脚本读取。
console.log(
  'SUMMARY ' +
    JSON.stringify({
      ok: exitCode === 0,
      exitCode,
      combos: results.summary.combos,
      captures: results.summary.captures,
      failed: problems.failedCaptures.length,
      overflowX: problems.overflowX.length,
      pageErrors: results.summary.pageErrors,
      consoleErrors: results.summary.consoleErrors,
      externalRequests: results.summary.externalRequests,
      httpErrors: results.summary.httpErrors,
      http5xx: problems.http5xx,
      hostApproval: results.summary.hostApproval,
      jumpLatest: results.summary.jumpLatest.map((s) =>
        s.present
          ? `${s.combo}:${s.gapToComposer}/${s.centerOffset}/${s.afterClick?.pillRemoved ? 'ok' : 'stuck'}`
          : `${s.combo}:absent`,
      ),
      completedCard: results.summary.completedCards.map((s) =>
        s.present
          ? `${s.combo}:${s.centerDiff}/${s.gapAfterStatus}/${s.spaceBelowMeta}`
          : `${s.combo}:absent`,
      ),
      minFont: Object.fromEntries(Object.entries(results.summary.scenarios).map(([id, s]) => [id, s.minFont?.min ?? null])),
      smallText: Object.fromEntries(Object.entries(results.summary.scenarios).map(([id, s]) => [id, s.smallText?.max ?? null])),
      approval: Object.fromEntries(
        Object.entries(results.summary.scenarios)
          .filter(([, s]) => s.approvals.length)
          .map(([id, s]) => [
            id,
            s.approvals.map((a) => ({
              selector: a.selector,
              border: a.border.color,
              background: a.background.color,
              radius: a.borderRadius,
              // 无法解析的颜色记为 null，不冒充「非琥珀色」。
              amber: amberFlag(a.border) ?? amberFlag(a.background),
            })),
          ]),
      ),
      digest: results.summary.digest,
      results: resolve(outputDir, 'results.json'),
    }),
);
// 等 stdout 写完再退出，避免管道输出被截断。
await new Promise((resolve) => process.stdout.write('', resolve));
process.exit(exitCode);

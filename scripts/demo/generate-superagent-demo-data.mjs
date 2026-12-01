import { createHash } from 'node:crypto';
import { mkdir, writeFile, utimes } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cycleOccurrence } from '../../shared/cycle-timing.mjs';

export const DEMO_SEED = 'astral-personal-20261130-v1';
export function generateSuperagentDemoData(seed = DEMO_SEED) {
  const at = '2026-11-30T01:00:00.000Z',
    now = Date.parse(at);
  const id = (label) => {
    const h = createHash('sha256')
      .update(seed + ':' + label)
      .digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const workspaceFiles = {
    'README.md':
      '# 星屿专用演示工作区\n\n全部为演示数据。任务：整理本周的材料清单。\n公开演示标记：CORAL-42。不要访问本目录以外的文件。\n',
    'changes.csv':
      '日期,文件,变更,状态\n2026-11-29,notes/meeting.md,补充三项会议准备,待核对\n2026-11-30,todos.md,新增两项待办,已记录\n',
    'todos.md':
      '# 演示数据 · 待办\n- 11:00 前核对项目材料\n- 14:00 项目同步会\n- 本周补齐研究引用与证据\n',
    'notes/meeting.md':
      '# 演示数据 · 同步会\n需要准备：会议纪要、公开项目说明、待确认事项。\n材料不得包含真实个人信息或凭据。\n',
  };
  const templates = [
    {
      id: 'agenda',
      name: '日程与待办',
      prompt: '读取演示日程、未完成待办与目标，整理今天三件重点和截止风险。只报告。',
      cadence: 'daily',
      time: '08:30',
    },
    {
      id: 'workspace',
      name: '工作区变更',
      prompt: '只读检查专用演示工作区的文件与变更记录，给出有依据的变更清单，不修改、不执行命令。',
      cadence: 'daily',
      time: '18:00',
    },
    {
      id: 'review',
      name: '研究与目标复盘',
      prompt: '结合有界历史摘要，复盘演示研究目标的进度与证据缺口，列出下周优先级。',
      cadence: 'weekly',
      time: '18:00',
    },
  ];
  const computer = {
    deviceId: id('device'),
    projectId: id('computer-project'),
    deviceName: '演示 Mac',
    projectName: '演示工作项目',
    online: true,
    allowWrite: true,
    allowExecute: true,
    allowBackground: true,
  };
  const dph = {
    available: true,
    configured: true,
    guide: '',
    projectId: id('dph-project'),
    projectName: '演示 DPH 工作区',
  };
  const goal = {
    id: id('goal'),
    title: '完成研究材料',
    description: '收集公开资料，核对依据并整理一页总结。',
    status: 'active',
    revision: 1,
    createdAt: at,
    updatedAt: at,
    steps: ['收集公开资料', '核对三个证据缺口', '形成一页总结'].map((title, i) => ({
      id: id('step-' + i),
      title,
      status: i === 0 ? 'done' : i === 1 ? 'active' : 'pending',
    })),
  };
  const target = { kind: 'server', runtime: 'DPH', projectId: dph.projectId };
  const common = {
    date: null,
    weekday: 1,
    timezone: 'Asia/Shanghai',
    dstPolicy: 'shift-forward-first',
    goalId: goal.id,
    conversationId: null,
    enabled: true,
    historyCount: 3,
    revision: 1,
    pendingAt: null,
    backgroundLeaseId: null,
    authorization: null,
    activeRunId: null,
    source: null,
  };
  const plans = [
    {
      ...common,
      id: id('plan-agenda'),
      name: '每日重点整理',
      ...templates[0],
      template: 'agenda',
      target,
    },
    {
      ...common,
      id: id('plan-workspace'),
      name: '每日工作区变更清单',
      template: 'workspace',
      prompt: templates[1].prompt,
      cadence: 'daily',
      time: '18:00',
      target,
    },
    {
      ...common,
      id: id('plan-read'),
      name: '电脑只读巡检',
      template: 'workspace',
      prompt: '只读检查工作项目的材料与变更，不修改文件、不执行命令。',
      cadence: 'daily',
      time: '17:30',
      target: {
        kind: 'computer',
        deviceId: computer.deviceId,
        projectId: computer.projectId,
        access: 'read',
        execute: false,
      },
    },
    {
      ...common,
      id: id('plan-wait'),
      name: '整理演示项目文档',
      template: 'custom',
      prompt: '整理文档并更新项目说明。每期必须检查独立后台授权。',
      cadence: 'daily',
      time: '19:00',
      target: {
        kind: 'computer',
        deviceId: computer.deviceId,
        projectId: computer.projectId,
        access: 'edit',
        execute: false,
      },
    },
    {
      ...common,
      id: id('plan-lease'),
      name: '每周研究归档',
      template: 'review',
      prompt: '生成研究摘要并在演示项目内归档。',
      cadence: 'weekly',
      time: '18:30',
      target: {
        kind: 'computer',
        deviceId: computer.deviceId,
        projectId: computer.projectId,
        access: 'edit',
        execute: true,
      },
      backgroundLeaseId: id('lease'),
      authorization: {
        active: true,
        grantId: id('lease'),
        scope: 'timed',
        expiresAt: '2026-11-30T13:00:00.000Z',
        revoked: false,
      },
    },
  ].map((p, i) => ({
    ...p,
    id: id('plan-' + i),
    name: [
      '每日重点整理',
      '每日工作区变更清单',
      '电脑只读巡检',
      '整理演示项目文档',
      '每周研究归档',
    ][i],
    nextRunAt: new Date(cycleOccurrence(p, now, 1).at).toISOString(),
  }));
  const summaries = [
    '今天先核对材料，14:00 参加同步会；研究引用仍有三处需复核。',
    '4 个文件，changes.csv 记录两次变更；会议材料尚待核对。',
    '电脑只读检查完成，未修改任何文件。',
    '本期需要独立后台授权，尚未执行。',
    '研究摘要已归档，限时后台租约仍有效。',
  ];
  const runs = plans.map((p, i) => ({
    id: id('run-' + i),
    planId: p.id,
    title: p.name,
    taskId: id('task-' + i),
    conversationId: id('task-' + i),
    origin: p.target.kind === 'computer' ? 'computer' : 'dph',
    status: i === 3 ? 'waiting_user' : 'succeeded',
    summary: summaries[i],
    attention: i === 3 ? '这条周期计划需要修改文件，请批准独立后台权限。' : '',
    scheduledAt: new Date(now - i * 3600000).toISOString(),
    usage: i === 3 ? {} : { turns: 1, inputTokens: 800 + i * 10, outputTokens: 100 + i * 5 },
    authorizationRequired: i === 3,
  }));
  const tasks = runs.map((r, i) => ({
    id: r.taskId,
    title: r.title,
    input: plans[i].prompt,
    origin: r.origin,
    runtime: r.origin === 'dph' ? 'DPH' : 'Remote',
    conversationId: r.conversationId,
    status: r.status,
    report: r.summary,
    attention: r.attention,
    revision: 2,
    progress: i === 3 ? 0 : 100,
    createdAt: r.scheduledAt,
    updatedAt: r.scheduledAt,
    ...(r.origin === 'computer'
      ? { deviceId: computer.deviceId, projectId: computer.projectId }
      : {}),
    ...(i === 3
      ? {
          authorizationRequest: {
            taskId: r.taskId,
            access: 'edit',
            execute: false,
            deviceId: computer.deviceId,
            projectId: computer.projectId,
            backgroundPlanId: plans[i].id,
            reason: '整理文档需要更新项目说明，授权仅用于这条计划。',
          },
        }
      : {}),
    // Plan 4's lease is a background lease owned by the plan; the finished task
    // must not expose it as an instant composer lease.
  }));
  const direct = {
    id: id('delegated-task'),
    title: '只读检查演示材料',
    input: '只读检查README.md与changes.csv，回报文件清单及公开演示标记。',
    origin: 'dph',
    runtime: 'DPH',
    conversationId: id('delegated-task'),
    status: 'succeeded',
    report:
      '已读取 README.md 和 changes.csv。标记 CORAL-42；本周有两次资料更新，需要核对会议材料。',
    revision: 3,
    progress: 100,
    createdAt: at,
    updatedAt: at,
  };
  tasks.unshift(direct);
  const executions = Object.fromEntries(
    tasks
      .filter((t) => t.origin === 'dph')
      .map((t) => [
        t.id,
        {
          task: t,
          execution: {
            sessionId: id('native-' + t.id),
            readonly: true,
            usage: { turns: 1, inputTokens: 910, outputTokens: 140 },
            messages: [
              { id: '1', role: 'user', text: t.input },
              { id: '5', role: 'assistant', text: t.report },
            ],
            tools: [
              {
                id: 'tool-1',
                name: 'personal_workspace',
                status: 'completed',
                output: JSON.stringify({
                  path: 'README.md',
                  readOnly: true,
                  text: workspaceFiles['README.md'],
                }),
              },
            ],
          },
        },
      ]),
  );
  const chatMessages = [
    {
      id: id('chat-user-materials'),
      role: 'user',
      text: '帮我检查一下材料和工作区变更，告诉我下一步该做什么。',
      createdAt: new Date(now - 240000).toISOString(),
    },
    {
      id: id('chat-dispatch-materials'),
      role: 'assistant',
      text: '好，我会安排助手查阅材料和变更记录，整理后回来告诉你。',
      state: 'delegated',
      createdAt: new Date(now - 210000).toISOString(),
    },
    {
      id: id('chat-report-materials'),
      role: 'assistant',
      text: direct.report,
      taskId: direct.id,
      state: 'report',
      createdAt: new Date(now - 180000).toISOString(),
    },
    {
      id: id('chat-user-documents'),
      role: 'user',
      text: '每天帮我整理项目文档，需要修改文件时先问我。',
      createdAt: new Date(now - 120000).toISOString(),
    },
    {
      id: id('chat-document-approval'),
      role: 'assistant',
      text: '计划已准备好。更新项目说明需要你的授权，你也可以稍后再处理。',
      taskId: runs[3].taskId,
      state: 'report',
      createdAt: new Date(now - 60000).toISOString(),
    },
  ];
  const agenda = [
    {
      kind: 'todo',
      title: '核对项目材料',
      date: '2026-11-30',
      time: '11:00',
      notes: '核对公开说明、会议纪要与待确认事项。',
    },
    {
      kind: 'event',
      title: '项目同步会',
      date: '2026-11-30',
      time: '14:00',
      notes: '会议链接未配置。',
    },
    {
      kind: 'todo',
      title: '补齐研究引用',
      date: null,
      time: null,
      notes: '还有三处证据缺口。',
    },
  ].map((x, i) => ({
    ...x,
    id: id('agenda-' + i),
    done: false,
    revision: 1,
    createdAt: at,
    updatedAt: at,
  }));
  return {
    schema: 1,
    seed,
    generatedAt: at,
    label: '演示数据',
    account: { id: id('account'), username: 'democaretaker', displayName: '演示访客' },
    computer,
    dph,
    agenda,
    goals: [goal],
    templates,
    plans,
    runs,
    tasks,
    executions,
    workspaceFiles,
    chatMessages,
  };
}
export async function writeSuperagentDemoData(output, { seed = DEMO_SEED } = {}) {
  const data = generateSuperagentDemoData(seed);
  await mkdir(output, { recursive: true, mode: 0o700 });
  await writeFile(resolve(output, 'dataset.json'), JSON.stringify(data, null, 2) + '\n');
  for (const [path, content] of Object.entries(data.workspaceFiles)) {
    const file = resolve(output, 'workspace', path);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, content, { mode: 0o600 });
    await utimes(file, new Date(data.generatedAt), new Date(data.generatedAt));
  }
  return data;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = resolve(process.argv[2] || 'demo/superagent');
  await writeSuperagentDemoData(output);
  console.log(output);
}

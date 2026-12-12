import { createRadarExamples, scanRadarExamples } from './focus-radar-demo.ts';
import type { FocusRadarRule } from './FocusRadarPage';
import { demoDphFindings, investmentDemoDashboard, investmentDemoHoldings } from './investment-demo.ts';
import type { DirectMessage, LocationShare, User } from './types';
import { mailActionTitles, mailOperationSchema } from '../../shared/mail-actions.mjs';
import { defaultMailCacheSettings, mailCacheSettingsSchema } from '../../shared/mail-history.mjs';
import { mailAssistantDefaults, mailAssistantInput } from '../../shared/mail-assistant.mjs';
import {
  projectCaptureCreate,
  projectCaptureCursor,
  projectProgressConfirm,
  projectProgressCreate,
  projectProgressUpdate,
} from '../../shared/project-progress.mjs';
import type { z } from 'zod';

type Body = Record<string, unknown>;
type Route = (path: string, method: string, body: Body, url: URL) => Response | undefined;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status: number, error: string) => json({ error }, status);
const stamp = (minutes = 0) => new Date(Date.now() + minutes * 60_000).toISOString();
const string = (value: unknown) => typeof value === 'string' ? value : '';
const uid = (): string => crypto.randomUUID();
const object = (value: unknown): Body =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Body : {};
const integer = (value: unknown, fallback: number, min: number, max: number) => {
  const number = typeof value === 'string' && value !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number >= min && number <= max
    ? number : fallback;
};

type ProjectInput = z.infer<typeof projectProgressUpdate>;
type Confirmation = { at: string; version: string; commit: string };
type Stage = ProjectInput['stages'][number] & { confirmation: Confirmation | null };
type Project = Omit<ProjectInput, 'stages'> & {
  id: string;
  name: string;
  source: 'manual' | 'existing';
  configured: boolean;
  stages: Stage[];
};
type Capture = z.infer<typeof projectCaptureCreate> & { id: string; createdAt: string };

function createWorkbenchDemo(): Route {
  const version = '0.11.1-demo';
  const commit = '9f4cedfe130d27db5e21d8ca13c177c19bc87e00a';
  const projects: Project[] = [{
    id: 'demo-project', name: '星屿发布演练', source: 'manual', configured: true,
    revision: 1, version, commit, nextStep: '走查手机端流程，并在回归记录中填写结果。',
    stages: [
      { id: uid(), title: '汇总离线回归结果', status: 'running', blocker: '', nextStep: '补齐手机端记录。', evidence: [], confirmation: null },
      { id: uid(), title: '工作台走查', status: 'pending_review', blocker: '', nextStep: '核对演示截图和断言。', evidence: [
        { label: '演示回归摘要', reference: 'demo/workbench-smoke.json', version, commit },
      ], confirmation: null },
      { id: uid(), title: '整理验收设备', status: 'blocked', blocker: '等待确认同包验收窗口。', nextStep: '', evidence: [], confirmation: null },
    ],
  }, {
    id: 'demo-research-project', name: '模型评测笔记', source: 'existing', configured: false,
    revision: 0, version: '', commit: '', nextStep: '', stages: [],
  }];
  const captures: Capture[] = [{
    id: uid(), captureId: uid(), projectId: projects[0].id, title: '会议记录',
    text: '  https://example.invalid/meeting\r\n整理会议记录。  ', createdAt: stamp(-28),
  }];
  const goals = [{
    id: uid(), title: '完成离线发布演练', description: '用合成数据走完业务页和交付流程。',
    status: 'active', createdAt: stamp(-1440), updatedAt: stamp(-25),
    steps: [
      { id: uid(), title: '收集演示素材', done: true, status: 'done' },
      { id: uid(), title: '逐页核对状态变化', done: false, status: 'active' },
    ],
  }];
  function expose(project: Project) {
    const matches = (item: { version: string; commit: string }) =>
      Boolean(project.version && project.commit && item.version === project.version && item.commit === project.commit);
    return {
      ...project,
      captureCount: captures.filter((item) => item.projectId === project.id).length,
      stages: project.stages.map((stage) => ({
        ...stage,
        evidence: stage.evidence.map((item) => ({ ...item, matchesCurrent: matches(item) })),
        verification: stage.evidence.some(matches) ? 'matched' : 'unverified',
        confirmation: stage.confirmation && { ...stage.confirmation, matchesCurrent: matches(stage.confirmation) },
      })),
    };
  }

  const base = '/api/assistant/project-progress';
  return (path, method, body, url) => {
    if (path === '/api/goals' && method === 'GET') return json({ goals });
    if (path === base && method === 'GET') return json({
      projects: projects.map(expose).sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name, 'zh-CN')),
    });
    const detail = /^\/api\/assistant\/project-progress\/projects\/([^/]+)\/captures\/([^/]+)$/.exec(path);
    if (detail && method === 'GET') {
      const id = projectCaptureCursor.safeParse(detail[2]);
      if (!id.success) return fail(400, '捕获记录编号无效。');
      const item = captures.find(row => row.projectId === detail[1] && row.id === id.data);
      return item && projects.some(project => project.id === item.projectId)
        ? json({ item }) : fail(404, '捕获记录不存在。');
    }
    const match = /^\/api\/assistant\/project-progress\/projects\/([^/]+)(?:\/(confirm|captures))?$/.exec(path);
    if (match?.[2] === 'captures' && method === 'GET') {
      const project = projects.find((item) => item.id === match[1]);
      if (!project) return fail(404, '项目不存在。');
      const items = captures.filter((item) => item.projectId === project.id);
      const cursor = url.searchParams.get('before');
      const anchor = items.findIndex((item) => item.id === cursor);
      if (cursor && anchor < 0) return fail(404, '捕获分页位置不存在。');
      const page = items.slice(anchor + 1, anchor + 21);
      return json({ items: page, nextCursor: items.length > anchor + 21 ? page.at(-1)?.id : null });
    }
    return writeProject(path, method, body, match);
  };

  function writeProject(path: string, method: string, body: Body, match: RegExpExecArray | null) {
    if (path === base + '/projects' && method === 'POST') {
      const input = projectProgressCreate.safeParse(body);
      if (!input.success) return fail(400, '请输入有效的项目名称。');
      const { name, requestId } = input.data;
      const existing = requestId && projects.find(item => item.id === requestId);
      if (existing) {
        if (existing.source !== 'manual' || existing.name !== name) return fail(409, '此创建编号已用于其他项目。');
        return json({ project: expose(existing) });
      }
      if (projects.filter(item => item.source === 'manual').length >= 100)
        return fail(409, '当前账号已达到手工项目上限。');
      const project: Project = {
        name, id: requestId ?? uid(), source: 'manual', configured: true, revision: 1,
        version: '', commit: '', nextStep: '', stages: [],
      };
      projects.unshift(project);
      return json({ project: expose(project) }, 201);
    }
    if (path === base + '/captures' && method === 'POST') {
      const input = projectCaptureCreate.safeParse(body);
      if (!input.success) return fail(400, '捕获内容或项目编号无效。');
      const value = input.data;
      const previous = captures.find((item) => item.captureId === value.captureId);
      if (previous) {
        if (previous.projectId !== value.projectId || previous.title !== value.title || previous.text !== value.text)
          return fail(409, '此捕获编号已用于其他内容。');
        return json({ item: previous });
      }
      const project = projects.find((item) => item.id === value.projectId);
      if (!project) return json({ code: 'PROJECT_CAPTURE_NOT_WRITTEN', error: '原项目不可用，内容未写入。' }, 404);
      if (!project.configured) Object.assign(project, { configured: true, revision: 1 });
      const item = { ...value, id: uid(), createdAt: stamp() };
      captures.unshift(item);
      return json({ item }, 201);
    }
    const editing = !!match && !match[2] && method === 'PATCH';
    const confirming = match?.[2] === 'confirm' && method === 'POST';
    if (!editing && !confirming) return undefined;
    const project = projects.find((item) => item.id === match?.[1]);
    if (!project) return fail(404, '项目不存在。');
    if (editing) {
      const input = projectProgressUpdate.safeParse(body);
      if (!input.success) return fail(400, '项目进度填写有误。');
      if (input.data.revision !== project.revision) return fail(409, '项目已更新，请刷新后重试。');
      const { revision, ...progress } = input.data;
      const stages = progress.stages.map((stage) => {
        const { confirmation = null, ...previous } = project.stages.find((item) => item.id === stage.id) ?? {};
        return { ...stage, confirmation: JSON.stringify(previous) === JSON.stringify(stage) ? confirmation : null };
      });
      const changed = !project.configured || progress.version !== project.version || progress.commit !== project.commit ||
        progress.nextStep !== project.nextStep || JSON.stringify(stages) !== JSON.stringify(project.stages);
      if (changed) Object.assign(project, progress, { stages, configured: true, revision: revision + 1 });
    } else {
      const input = projectProgressConfirm.safeParse(body);
      if (!input.success) return fail(400, '确认请求有误。');
      if (input.data.revision !== project.revision) return fail(409, '项目已更新，请刷新后重试。');
      const stage = project.stages.find((item) => item.id === input.data.stageId);
      if (!stage) return fail(404, '阶段不存在。');
      const existing = stage.confirmation;
      if (!existing || !project.version || !project.commit || existing.version !== project.version || existing.commit !== project.commit) {
        stage.confirmation = { at: stamp(), version: project.version, commit: project.commit };
        project.revision++;
      }
    }
    return json({ project: expose(project) });
  }
}

type MailOperation = z.infer<typeof mailOperationSchema>;
type Mail = ReturnType<typeof makeMail>;
type MailAction = {
  operation: MailOperation;
  id: string;
  action: MailOperation['action'];
  title: string;
  mailbox: string | null;
  destination: string | null;
  messages: Pick<Mail, 'uid' | 'subject' | 'from'>[];
  groups?: Extract<MailOperation, { action: 'organize' }>['groups'];
  expiresAt: string;
  state: 'prepared' | 'done' | 'denied';
  result?: { count: number };
};
const mailboxSeed = [
  { path: 'INBOX', name: '收件箱', specialUse: null },
  { path: 'Archive', name: '归档', specialUse: '\\Archive' },
  { path: 'Drafts', name: '草稿箱', specialUse: '\\Drafts' },
  { path: 'Sent', name: '已发送', specialUse: '\\Sent' },
  { path: 'Trash', name: '回收站', specialUse: '\\Trash' },
];

function makeMail(uid: number, subject: string, from: string, text: string, to: string, date: string, seen: boolean, mailbox = 'INBOX') {
  const fromAddress = /<([^>]+)>/.exec(from)?.[1] || from;
  return {
    uid, subject, from, to, date, seen, flagged: false, size: new TextEncoder().encode(text).length,
    mailbox, text, fromAddress, replyTo: fromAddress, messageId: '<demo-' + uid + '@astral.invalid>',
    hasHtml: false, remoteImageCount: 0, truncated: false, attachments: [],
  };
}
function mailSummary({ uid, subject, from, to, date, seen, flagged, size }: Mail) {
  return { uid, subject, from, to, date, seen, flagged, size };
}

type DraftMail = (body: Body) => Response;
function createMailDemo(draftMail?: DraftMail): Route {
  const address = 'zihao@demo.astral.invalid';
  const account = { provider: 'gmail', providerLabel: 'Gmail · 演示邮箱', address, createdAt: stamp(-4320), updatedAt: stamp(-30) };
  let connected = true;
  let folders = mailboxSeed.map((folder) => ({ ...folder }));
  let cache = { ...defaultMailCacheSettings };
  let assistant = { ...mailAssistantDefaults };
  const assistantRuns: { id: number; kind: string; mailbox: string; digest: string; messages: ReturnType<typeof mailSummary>[]; createdAt: string; read: boolean }[] = [];
  let serial = 106;
  const mail: Mail[] = [
    makeMail(106, '项目周报等待确认', '设计组 <design@demo.astral.invalid>',
      '本周工作台走查已完成。请在下次评审前确认移动端处理顺序和验收依赖。', address, stamp(-34), false),
    makeMail(105, 'Re: 模型评测消融实验进度', '林老师 <lin@demo.astral.invalid>',
      '昨天的草稿已经看过。请在周会前补一组改写场景下的 AUC 样例，并在备注中注明这是一组合成验证。', address, stamp(-90), false),
    makeMail(104, '离线演示构建结果', 'CI <ci@demo.astral.invalid>',
      '合成工作流已跑通。请检查移动和桌面入口能使用同一份构建。', address, stamp(-150), true),
    makeMail(103, '周三评审议程已更新', '项目组 <review@demo.astral.invalid>',
      '议程新增交互走查与交付计划，欢迎提前补充评审项。', address, stamp(-214), true),
    makeMail(102, '上周回归交接', '同事 <team@demo.astral.invalid>',
      '本邮件已归档，仍可以在归档中查看和恢复。', address, stamp(-1440), true, 'Archive'),
  ];
  const actions = new Map<string, MailAction>();
  const drafts = new Map<string, number>();
  const sendPreviews = new Map<string, { id: string; to: string[]; subject: string; text: string; expiresAt: number }>();
  const sent = new Set<string>();
  const sentReceipts = new Map<string, { ok: boolean; messageId: string; to: string[]; subject: string }>();
  const list = (mailbox: string) => mail.filter((item) => item.mailbox === mailbox);
  const find = (mailbox: string, id: string | number) => mail.find((item) => item.mailbox === mailbox && String(item.uid) === String(id));
  const count = (mailbox: string) => list(mailbox).filter((item) => !item.seen).length;
  const cacheInfo = () => ({ settings: cache, usage: { entries: mail.length, bytes: mail.reduce((size, item) => size + item.size, 0) } });
  const folderExists = (path: string) => folders.some((item) => item.path === path);
  const actionView = ({ operation: _operation, ...value }: MailAction) => json(value);

  function history(url: URL, mailbox: string) {
    const params = url.searchParams;
    const query = (params.get('q') || '').trim().toLowerCase();
    const since = params.get('since');
    const before = params.get('before');
    const cursor = integer(params.get('cursor'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
    const limit = integer(params.get('limit'), cache.pageSize, 1, 100);
    const rows = list(mailbox).filter((item) =>
      (!query || [item.subject, item.from, item.to, item.text].some((value) => value.toLowerCase().includes(query))) &&
      (params.get('unread') !== '1' || !item.seen) && (!since || item.date.slice(0, 10) >= since) &&
      (!before || item.date.slice(0, 10) < before));
    const ordered = rows.filter((item) => item.uid < cursor).sort((a, b) => b.uid - a.uid);
    const page = ordered.slice(0, limit);
    const hasMore = ordered.length > limit;
    return {
      messages: page.map(mailSummary), uidValidity: '20261211', total: rows.length,
      scannedFrom: page.at(-1)?.uid ?? null, hasMore, nextCursor: hasMore ? String(page.at(-1)?.uid) : null,
    };
  }

  function prepareAction(body: Body) {
    const parsed = mailOperationSchema.safeParse(body);
    if (!parsed.success) return fail(400, '邮件操作参数无效。');
    const operation = parsed.data;
    const mailbox = 'mailbox' in operation ? operation.mailbox : null;
    const groups = operation.action === 'organize' ? operation.groups : undefined;
    const uids = 'uids' in operation ? operation.uids : groups?.flatMap((group) => group.uids) ?? [];
    const messages = uids.flatMap((id) => {
      const item = mailbox && find(mailbox, id);
      return item ? [{ uid: item.uid, subject: item.subject, from: item.from }] : [];
    });
    if (messages.length !== uids.length) return fail(404, '选中的邮件已被移走。');
    const destination = 'destination' in operation ? operation.destination
      : 'name' in operation ? operation.name : operation.action === 'trash' ? 'Trash' : null;
    if ('destination' in operation && (!folderExists(operation.destination) || operation.destination === mailbox))
      return fail(400, '目标文件夹无效。');
    const action: MailAction = {
      id: uid(), operation, action: operation.action, title: mailActionTitles[operation.action],
      mailbox, destination, messages, groups, expiresAt: stamp(10), state: 'prepared',
    };
    actions.set(action.id, action);
    return actionView(action);
  }

  function applyAction(action: MailAction) {
    const op = action.operation;
    if (action.messages.some(({ uid: id }) => !find(action.mailbox ?? '', id)))
      return fail(409, '邮件状态已改变，请重新选择。');
    switch (op.action) {
      case 'read':
      case 'unread':
        for (const item of list(op.mailbox)) if (op.uids.includes(item.uid)) item.seen = op.action === 'read';
        break;
      case 'move':
      case 'trash':
      case 'restore':
        if (!action.destination || !folderExists(action.destination)) return fail(404, '目标文件夹不存在。');
        for (const item of list(op.mailbox)) if (op.uids.includes(item.uid)) item.mailbox = action.destination;
        break;
      case 'create-folder':
      case 'rename-folder':
        if (folderExists(op.name)) return fail(409, '已有同名文件夹。');
        if (op.action === 'rename-folder') {
          if (mailboxSeed.some((item) => item.path === op.mailbox) || !folderExists(op.mailbox))
            return fail(400, '不能重命名这个文件夹。');
          folders = folders.map((item) => item.path === op.mailbox ? { ...item, path: op.name, name: op.name } : item);
          for (const item of list(op.mailbox)) item.mailbox = op.name;
        } else folders.push({ path: op.name, name: op.name, specialUse: null });
        break;
      case 'organize':
        if (op.groups.some((group) => (!group.create && !folderExists(group.destination)) || group.destination === op.mailbox))
          return fail(400, '存在无效的分类目标。');
        for (const group of op.groups) {
          if (!folderExists(group.destination)) folders.push({ path: group.destination, name: group.destination, specialUse: null });
          for (const item of list(op.mailbox)) if (group.uids.includes(item.uid)) item.mailbox = group.destination;
        }
    }
    action.state = 'done';
    action.result = { count: action.messages.length };
    return actionView(action);
  }

  return (path, method, body, url) => {
    const mailbox = url.searchParams.get('mailbox') || 'INBOX';
    if (path === '/api/mail/account' && method === 'GET') return json({ account: connected ? account : null });
    if (path === '/api/mail/account' && method === 'POST') return fail(400, '演示邮箱使用固定合成账号。');
    if (path === '/api/mail/account' && method === 'DELETE') {
      connected = false;
      return json({ ok: true });
    }
    if (path === '/api/mail/unread' && method === 'GET') return json({
      configured: connected, available: true, count: connected ? count(mailbox) : 0, mailbox,
    });
    if (path === '/api/mail/mailboxes' && method === 'GET') return json({
      mailboxes: connected ? folders.map((folder) => ({ ...folder, unread: count(folder.path) })) : [],
    });
    if (path === '/api/mail/cache' && method === 'GET') return json(cacheInfo());
    if (path === '/api/mail/cache' && method === 'POST') {
      const parsed = mailCacheSettingsSchema.safeParse(body);
      if (!parsed.success) return fail(400, '邮件缓存设置无效。');
      cache = parsed.data;
      return json(cacheInfo());
    }
    if (path === '/api/mail/messages' && method === 'GET') return json(history(url, mailbox));
    const single = /^\/api\/mail\/messages\/(\d+)(?:\/(summarize|draft|save-draft|send))?$/.exec(path);
    if (single && ((!single[2] && method === 'GET') || (single[2] && method === 'POST'))) {
      const item = find(string(body.mailbox) || mailbox, single[1]);
      if (!item) return fail(404, '邮件不存在或已被移动。');
      if (!single[2]) return json(item);
      if (single[2] === 'summarize') return json({ summary: item.text, message: { uid: item.uid, subject: item.subject } });
      if (single[2] === 'draft') return json({ draft: '已收到，我会在下一次评审前核对并更新进展。' });
      if (single[2] === 'save-draft') return compose('draft', { ...body, id: 'reply-' + item.uid, to: [item.fromAddress], subject: 'Re: ' + item.subject });
      return fail(409, '请在演示编辑器中预览并确认发送。');
    }
    if (path === '/api/mail/digest' && method === 'POST') {
      const ids = Array.isArray(body.uids) ? body.uids : [];
      const messages = list(string(body.mailbox) || 'INBOX').filter((item) => !ids.length || ids.includes(item.uid));
      return json({ digest: messages.map((item) => '• ' + item.subject + '：' + item.text).join('\n'), messages: messages.map(mailSummary) });
    }
    if (path === '/api/mail/actions/prepare' && method === 'POST') return prepareAction(body);
    const match = /^\/api\/mail\/actions\/([^/]+)(?:\/(confirm|deny))?$/.exec(path);
    if (match && ((!match[2] && method === 'GET') || (match[2] && method === 'POST'))) {
      const action = actions.get(match[1]);
      if (!action) return fail(404, '邮件操作不存在。');
      if (!match[2]) return actionView(action);
      if (action.state !== 'prepared') {
        if (match[2] === 'confirm' && action.state === 'done' && body.confirm === true) return actionView(action);
        return fail(409, '邮件操作已处理。');
      }
      if (action.expiresAt <= stamp()) return fail(409, '邮件操作已过期。');
      if (match[2] === 'deny') {
        action.state = 'denied';
        return actionView(action);
      }
      return body.confirm === true ? applyAction(action) : fail(400, '需要明确确认。');
    }
    if (method === 'POST' && path === '/api/mail/compose/assist') {
      if (!connected) return fail(409, '演示邮箱已断开。');
      if (body.reply !== undefined) {
        const reply = object(body.reply);
        if (!find(string(reply.mailbox), Number(reply.uid))) return fail(404, '原邮件已被移动。');
      }
      return draftMail?.(body) ?? fail(503, '演示撰写助手未连接。');
    }
    const composer = /^\/api\/mail\/compose\/(draft|prepare|send)$/.exec(path);
    if (composer && method === 'POST') return compose(composer[1], body);
    if (path === '/api/mail/assistant' && method === 'GET') return json({ settings: assistant, runs: assistantRuns });
    if (path === '/api/mail/assistant' && method === 'POST') {
      try { assistant = mailAssistantInput(body); }
      catch { return fail(400, '邮件助理设置无效。'); }
      return json({ settings: assistant });
    }
    if (path === '/api/mail/assistant/run' && method === 'POST') {
      const messages = list(assistant.mailbox).slice(0, assistant.limit).map(mailSummary);
      const run = {
        id: assistantRuns.length + 1, kind: 'manual', mailbox: assistant.mailbox, digest: messages.map((item) => '• ' + item.subject).join('\n'),
        messages, createdAt: stamp(), read: false,
      };
      assistantRuns.unshift(run);
      return json({ run });
    }
    return undefined;
  };

  function compose(action: string, body: Body) {
    if (!connected) return fail(409, '演示邮箱已断开。');
    if (action === 'send') {
      const confirmation = string(body.confirmation);
      if (body.confirm !== true) return fail(400, '需要明确确认。');
      const receipt = sentReceipts.get(confirmation);
      if (receipt) return json(receipt);
      const preview = sendPreviews.get(confirmation);
      if (!preview) return fail(404, '发送确认不存在。');
      if (sent.has(preview.id)) return fail(409, '发送确认无效或已使用。');
      if (preview.expiresAt <= Date.now())
        return json({ error: '发送确认已过期，请重新检查内容。', code: 'MAIL_CONFIRMATION_EXPIRED' }, 409);
      sent.add(preview.id);
      sendPreviews.delete(confirmation);
      mail.push(makeMail(++serial, preview.subject, address, preview.text, preview.to.join(', '), stamp(), true, 'Sent'));
      const saved = drafts.get(preview.id);
      const index = mail.findIndex((item) => item.mailbox === 'Drafts' && item.uid === saved);
      if (index >= 0) mail.splice(index, 1);
      drafts.delete(preview.id);
      const result = { ok: true, messageId: uid(), to: preview.to, subject: preview.subject };
      sentReceipts.set(confirmation, result);
      return json(result);
    }
    const id = string(body.id);
    const to = Array.isArray(body.to) ? body.to.map(string).filter(Boolean) : [];
    const subject = string(body.subject);
    const text = string(body.text);
    if (body.reply !== undefined) {
      const reply = object(body.reply);
      const source = find(string(reply.mailbox), string(reply.uid) || Number(reply.uid));
      if (!source) return fail(404, '原邮件已被移动。');
      if (to.length !== 1 || to[0].toLowerCase() !== source.fromAddress.toLowerCase())
        return fail(400, '回复收件人必须为原邮件发件人。');
    }
    if (!id || (!subject.trim() && !text.trim())) return fail(400, '请输入主题或正文。');
    if (action === 'draft') {
      const previous = drafts.get(id);
      const number = previous ?? ++serial;
      const item = makeMail(number, subject || '（无主题）', address, text, to.join(', '), stamp(), true, 'Drafts');
      const index = mail.findIndex((row) => row.uid === previous && row.mailbox === 'Drafts');
      if (index >= 0) mail[index] = item;
      else mail.push(item);
      drafts.set(id, number);
      return json({ draftMailbox: 'Drafts', draftUid: number });
    }
    if (!to.length || sent.has(id)) return fail(409, '请输入收件人，或确认草稿尚未发送。');
    for (const [key, preview] of sendPreviews) if (preview.id === id) sendPreviews.delete(key);
    const confirmation = uid();
    const expiresAt = Date.now() + 5 * 60_000;
    sendPreviews.set(confirmation, { id, to, subject, text, expiresAt });
    return json({ confirmation, expiresAt, from: address, to, subject, text });
  }
}

type Holding = Omit<(typeof investmentDemoHoldings)[number], 'current_price' | 'cost_basis' | 'previous_close' | 'day_gain' | 'day_gain_percent' | 'price_as_of' | 'value'> & {
  current_price: number | null;
  cost_basis: number | null;
  previous_close: number | null;
  day_gain: number | null;
  day_gain_percent: number | null;
  price_as_of: string | null;
  value: number | null;
};
const holdingTypes = ['domestic_equity', 'international_equity', 'fund', 'gold', 'fx', 'bond', 'cash', 'cash_management', 'other'];
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const money = (value: number) => Number(value.toFixed(2));

function createInvestmentDemo(): Route {
  const holdings: Holding[] = structuredClone(investmentDemoHoldings);
  let generatedAt = stamp(-25);
  let quoteRound = 0;
  const schedules = [{
    id: uid(), kind: 'quotes', interval_minutes: 60, enabled: true,
    next_run_at: stamp(60), last_run_at: stamp(-25), last_status: 'ok', created_at: stamp(-1440), updated_at: stamp(-25),
  }];
  const transactions: { id: string; status: 'draft' | 'confirmed'; raw_text: string; created_at: string; parsed: Body }[] = [];
  const investigated = new Set(['fund:016790']);
  const target = { connectionId: 'demo-investment', projectId: 'demo-research-project', projectName: '投资查证', locationName: '演示工作区', origin: 'remote', location: 'computer', online: true };
  let preference: { target: typeof target | null; automatic: boolean } = { target, automatic: false };

  function portfolio() {
    const buckets: Record<string, number> = {};
    for (const item of holdings) buckets[item.asset_type] = money((buckets[item.asset_type] ?? 0) + (item.value ?? 0));
    const total = money(Object.values(buckets).reduce((sum, value) => sum + value, 0));
    const cash = money((buckets.cash ?? 0) + (buckets.cash_management ?? 0) + (buckets.bond ?? 0));
    return {
      source: 'demo_fixture', currency: 'CNY', holdings,
      data_as_of: holdings.flatMap((item) => item.price_as_of ? [item.price_as_of] : []).sort().at(-1) ?? null,
      summary: {
        total_capital: holdings.length ? total : null, cash_balance: cash, risk_assets: money(total - cash), buckets,
        holding_count: holdings.length, has_data: total > 0,
      },
    };
  }
  function assetData(kind: 'fund' | 'stock', code: string) {
    const candidates = kind === 'fund' ? investmentDemoDashboard.funds.rankings : investmentDemoDashboard.stocks.rankings;
    const candidate = candidates.find((item) => item.code === code);
    const holding = holdings.find((item) => item.symbol === code);
    return {
      ...(candidate?.research ?? holding?.research ?? { missing: ['演示数据中暂无走势、估值与分红资料'] }),
      code, kind, name: candidate?.name ?? holding?.name ?? code, source: '演示研究资料',
    };
  }
  function research(kind: 'fund' | 'stock', code: string) {
    const missing = assetData(kind, code).missing;
    const requested = investigated.has(kind + ':' + code);
    const findings = requested ? demoDphFindings(kind, code).map((item) => ({ ...item, sourceUrl: '' })) : [];
    return {
      findings, status: requested ? findings.length ? 'complete' : 'unavailable' : 'idle',
      conversationId: null, missing, canSubmit: missing.length > 0 && !requested, stale: false,
    };
  }

  return (path, method, body, url) => {
    const base = '/api/investment';
    if (path === base + '/dashboard' && method === 'GET') {
      const riskProfile = url.searchParams.get('risk_profile') || 'balanced';
      if (!['conservative', 'balanced', 'growth'].includes(riskProfile)) return fail(400, '风险偏好无效。');
      return json({ ...investmentDemoDashboard, generated_at: generatedAt, risk_profile: riskProfile, portfolio: portfolio() });
    }
    if (path === base + '/holdings' && method === 'GET') return json(portfolio());
    if (path === base + '/schedules' && method === 'GET') return json({ schedules });
    if (path === base + '/transactions' && method === 'GET') return json({ transactions });
    if (path === base + '/recommendations' && method === 'GET') return json({
      generated_at: generatedAt, expires_at: stamp(60), source_as_of: portfolio().data_as_of, payload: investmentDemoDashboard.daily_actions,
    });
    if (path === base + '/research/preferences' && method === 'GET') return json(preference);
    if (path === base + '/research/targets' && method === 'GET') return json({ targets: [target] });
    if (path === base + '/research/preferences' && method === 'PATCH') {
      const selected = object(body.target);
      const matched = selected.connectionId === target.connectionId && selected.projectId === target.projectId;
      if (typeof body.automatic !== 'boolean' || (body.target !== null && !matched) || (body.automatic && !matched))
        return fail(400, '请选择演示查证工作区。');
      preference = { target: matched ? target : null, automatic: body.automatic };
      return json(preference);
    }
    if ((path === base + '/asset-research' && method === 'GET') ||
        (path === base + '/research' && (method === 'GET' || method === 'POST'))) {
      const kind = method === 'GET' ? url.searchParams.get('kind') : body.kind;
      const supplied = method === 'GET' ? url.searchParams.get('code') : body.code;
      const code = string(supplied).trim();
      if ((kind !== 'fund' && kind !== 'stock') || !code || code.length > 16) return fail(400, '标的类型或代码无效。');
      if (path.endsWith('/asset-research')) {
        const data = assetData(kind, code);
        const extra = research(kind, code);
        return json(extra.findings.length ? { ...data, dph_research: extra } : data);
      }
      if (method === 'POST') {
        const selected = object(body.target);
        if (selected.connectionId !== target.connectionId || selected.projectId !== target.projectId)
          return fail(400, '请选择演示查证工作区。');
        investigated.add(kind + ':' + code);
      }
      return json(research(kind, code), method === 'POST' ? 202 : 200);
    }
    if (path === base + '/holdings/refresh' && method === 'POST') {
      generatedAt = stamp();
      ++quoteRound;
      let updated = 0;
      for (const item of holdings) {
        if (item.asset_type === 'cash' || item.current_price === null || !item.current_price) continue;
        const previous = investmentDemoHoldings.find((seed) => seed.id === item.id)?.current_price ?? item.current_price;
        item.previous_close = previous;
        item.current_price = Number((previous * (1 + (quoteRound % 7 + 1) / 1000)).toFixed(4));
        item.value = money(item.quantity * item.current_price);
        item.day_gain = money((item.current_price - previous) * item.quantity);
        item.day_gain_percent = money((item.current_price / previous - 1) * 100);
        item.price_as_of = generatedAt;
        updated++;
      }
      return json({ updated, holdings });
    }
    if (path === base + '/holdings' && method === 'POST') {
      const name = string(body.name).trim(), assetType = string(body.asset_type);
      const quantity = numberOrNull(body.quantity), price = numberOrNull(body.current_price);
      if (!name || name.length > 120 || !holdingTypes.includes(assetType) || !quantity || quantity > 1e12)
        return fail(400, '持仓名称、类别或数量无效。');
      const holding: Holding = {
        id: uid(), asset_type: assetType, name, symbol: string(body.symbol).trim().slice(0, 32), quantity,
        cost_basis: numberOrNull(body.cost_basis), current_price: price, previous_close: null,
        day_gain: null, day_gain_percent: null, currency: 'CNY',
        price_as_of: price === null ? null : stamp(), source: '演示手工持仓', value: price === null ? null : money(quantity * price),
      };
      holdings.unshift(holding);
      return json({ holding }, 201);
    }
    const holding = /^\/api\/investment\/holdings\/([^/]+)$/.exec(path);
    if (holding && method === 'DELETE') {
      const index = holdings.findIndex((item) => item.id === holding[1]);
      if (index < 0) return fail(404, '持仓不存在。');
      holdings.splice(index, 1);
      return json({ deleted: true });
    }
    if (path === base + '/schedules' && method === 'POST') {
      const kind = string(body.kind), interval = integer(body.interval_minutes, 30, 30, 1440);
      if (!['quotes', 'recommendations'].includes(kind)) return fail(400, '计划类型无效。');
      const existing = schedules.find((item) => item.kind === kind);
      const update = { interval_minutes: interval, enabled: body.enabled !== false, next_run_at: stamp(interval), updated_at: stamp() };
      if (existing) Object.assign(existing, update);
      else schedules.push({ id: uid(), kind, last_run_at: '', last_status: 'scheduled', created_at: stamp(), ...update });
      return json({ schedules }, 201);
    }
    if (path === base + '/transactions/preview' && method === 'POST') {
      const text = string(body.text).trim();
      if (!text || text.length > 4000) return fail(400, '请输入交易记录。');
      const symbol = /\b\d{6}\b/.exec(text)?.[0] ?? '';
      const candidate = holdings.find((item) => symbol && item.symbol === symbol);
      const quantity = Number(/(\d+(?:\.\d+)?)\s*[份股]/u.exec(text)?.[1]) || null;
      const amount = Number(/(\d+(?:\.\d+)?)\s*[元块]/u.exec(text)?.[1]) || null;
      const type = /卖出|赎回|卖了/u.test(text) ? 'sell' : /定投/u.test(text) ? 'recurring' : /分红/u.test(text) ? 'dividend' : 'buy';
      const parsed = {
        type, symbol, quantity, amount, name: candidate?.name ?? (/标的为\s*([^（(，]+)/u.exec(text)?.[1] || symbol || '待确认标的').trim(),
        asset_type: candidate?.asset_type ?? 'fund', confidence: symbol && (amount || quantity) ? 'high' : 'low',
        needs_clarification: !(symbol && (amount || quantity)),
        suggestions: symbol ? [] : holdings.filter((item) => item.symbol).slice(0, 3).map((item) => ({
          name: item.name, symbol: item.symbol, asset_type: item.asset_type, similarity: 0.62,
        })),
      };
      const transaction = { id: uid(), status: 'draft' as const, raw_text: text, created_at: stamp(), parsed };
      transactions.unshift(transaction);
      return json({ transaction, parsed }, 201);
    }
    const commit = /^\/api\/investment\/transactions\/([^/]+)\/commit$/.exec(path);
    if (commit && method === 'POST') {
      const transaction = transactions.find((item) => item.id === commit[1]);
      if (!transaction) return fail(404, '交易草稿不存在。');
      if (transaction.parsed.needs_clarification) return fail(409, '请先核对标的与数量或金额。');
      transaction.status = 'confirmed';
      return json({ transaction });
    }
    return undefined;
  };
}

function createRadarDemo(): Route {
  const examples = createRadarExamples();
  const mailNotices: Record<string, number> = { 'demo-mail-schedule': 106, 'demo-mail-review': 103 };
  let snapshot = {
    ...examples.initial,
    items: examples.initial.items.map((item) => {
      const mailUid = mailNotices[item.noticeId];
      return mailUid ? { ...item, target: {
        type: 'mail' as const, mailbox: 'INBOX', uid: mailUid, revision: 'a'.repeat(64), uidValidity: '20261211',
      } } : item;
    }),
  };
  return (path, method, body) => {
    const base = '/api/focus-radar';
    if (path === base && method === 'GET') return json(snapshot);
    if (path === base + '/unread' && method === 'GET') return json({ unreadCount: snapshot.items.filter((item) => !item.readAt).length });
    if (path === base + '/scan' && method === 'POST') {
      snapshot = scanRadarExamples(snapshot, examples.next);
      return json(snapshot);
    }
    const ruleRoute = /^\/api\/focus-radar\/rules\/([^/]+)$/.exec(path);
    if ((path === base + '/rules' && method === 'POST') || (ruleRoute && method === 'PATCH')) {
      const previous = ruleRoute ? snapshot.rules.find((rule) => rule.id === ruleRoute[1]) : undefined;
      if (ruleRoute && !previous) return fail(404, '关注规则不存在。');
      if (previous && previous.revision !== body.revision) return fail(409, '关注规则已更新。');
      const id = previous ? previous.id : string(body.id);
      const title = string(body.title ?? previous?.title).trim();
      const keywords = Array.isArray(body.keywords) ? body.keywords.map(string).map((word) => word.trim()) : previous?.keywords ?? [];
      const source = body.source ?? previous?.source;
      if (!id || !title || title.length > 80 || !keywords.length || keywords.length > 12 ||
          keywords.some((word) => !word || word.length > 60) || (source !== 'all' && source !== 'mail' && source !== 'assistant'))
        return fail(400, '关注规则填写有误。');
      if (!previous && snapshot.rules.some((rule) => rule.id === id)) return fail(409, '关注规则编号已使用。');
      const rule: FocusRadarRule = {
        id, title, keywords, source, enabled: typeof body.enabled === 'boolean' ? body.enabled : previous?.enabled ?? true,
        revision: (previous?.revision ?? 0) + 1,
        createdAt: previous?.createdAt ?? stamp(), updatedAt: stamp(), lastCheckedAt: previous?.lastCheckedAt ?? null,
      };
      snapshot = { ...snapshot, rules: previous ? snapshot.rules.map((item) => item.id === id ? rule : item) : [rule, ...snapshot.rules] };
      return json({ rule }, previous ? 200 : 201);
    }
    const itemRoute = /^\/api\/focus-radar\/items\/([^/]+)$/.exec(path);
    if (itemRoute && method === 'PATCH') {
      const previous = snapshot.items.find((item) => item.id === itemRoute[1] || encodeURIComponent(item.id) === itemRoute[1]);
      if (!previous) return fail(404, '关注动态不存在。');
      const item = {
        ...previous,
        readAt: typeof body.read === 'boolean' ? body.read ? stamp() : null : previous.readAt,
        savedAt: typeof body.saved === 'boolean' ? body.saved ? stamp() : null : previous.savedAt,
      };
      snapshot = { ...snapshot, items: snapshot.items.map((row) => row.id === item.id ? item : row) };
      return json({ item });
    }
    return undefined;
  };
}

type DemoQuestion = {
  id: string;
  kind: 'choice' | 'short';
  prompt: string;
  options?: string[];
  revision: number;
  correctIndex?: number;
  referenceAnswer?: string;
  rubric?: string[];
  explanation: string;
};
type DemoAttempt = {
  id: string;
  lessonId: string;
  questionId: string;
  questionRevision: number;
  question: Pick<DemoQuestion, 'prompt' | 'options'>;
  answer: { choiceIndex: number } | { text: string };
  score: number;
  feedback: string;
  passed: boolean;
  method: 'exact' | 'ai';
  correctIndex?: number;
  referenceAnswer?: string;
  rubric?: string[];
  explanation: string;
  createdAt: string;
};
type DemoLesson = {
  source?: 'explore';
  choiceCount: number; shortCount: number; background?: boolean;
  id: string; topic: string; title: string; level: string; createdAt: string;
  readyAt: number;
  explanation: string; questions: DemoQuestion[]; attempts: DemoAttempt[];
};
type WrongAnswer = {
  lessonId: string; questionId: string; title: string;
  question: ReturnType<typeof publicQuestion>; lastAttempt: DemoAttempt;
  wrongCount: number; reviewCount: number; resolved: boolean; updatedAt: string;
};
function publicQuestion({ id, kind, prompt, options, revision }: DemoQuestion) {
  return { id, kind, prompt, ...(options ? { options } : {}), revision };
}
function lessonView(lesson: DemoLesson, detail = false) {
  const { explanation, attempts, questions, readyAt, ...summary } = lesson;
  const remaining = readyAt - Date.now();
  const ready = remaining <= 0;
  const view = {
    ...summary,
    status: ready ? 'ready' : 'generating',
    progress: {
      stage: ready ? 'ready' : 'questions',
      completed: ready ? questions.length : remaining < 500 ? Math.floor(questions.length / 2) : 0,
      total: questions.length,
    },
  };
  return detail ? { ...view, explanation, attempts, questions: ready ? questions.map(publicQuestion) : [] } : view;
}
function makeLesson(id: string, topic: string, level: string, choices: number, shorts: number): DemoLesson {
  const contexts = ['向同学讲解概念时', '设计验证任务时', '遇到边界例子时', '复盘一次失败时'];
  const questions = Array.from({ length: choices + shorts }, (_, index): DemoQuestion => {
    const base = { id: 'q' + (index + 1), revision: 1 };
    const context = contexts[index % contexts.length];
    if (index < choices) {
      const correctIndex = index % 3;
      const options = ['只重复讲义中的原句', '直接把一个例子当成普遍结论'];
      options.splice(correctIndex, 0, '说明适用条件，并用例子和反例核对');
      return {
        ...base, kind: 'choice', prompt: context + '，用哪种方法核对自己对「' + topic + '」的理解？',
        options, correctIndex, explanation: '适用条件说明结论何时成立，反例可以检验因条件遗漏导致的错误。',
      };
    }
    return {
      ...base, kind: 'short', prompt: context + '，如何检查「' + topic + '」的解释是否可靠？',
      referenceAnswer: '先说明适用条件，给一个具体例子，再用反例核对条件是否缺失。',
      rubric: ['说出适用条件', '举出实例', '说明反例如何用于检查'],
      explanation: '用一个可复现的例子和一个边界反例分别验证解释。',
    };
  });
  return {
    id, topic, title: topic, level, choiceCount: choices, shortCount: shorts, createdAt: stamp(), readyAt: 0,
    explanation: '## ' + topic + '\n\n这是离线练习讲义。先写下你对主题的解释和适用条件，再选一个小例子验证你的解释。\n\n把例子的一个条件改掉，观察原结论是否仍成立。最后，选择一句需要修订的表述，再用自己的话重写。',
    questions, attempts: [],
  };
}

function createLearningDemo(): Route {
  let maximum = 30;
  const starter = makeLesson(uid(), '注意力机制的直觉', 'beginner', 2, 1);
  starter.createdAt = stamp(-180);
  starter.explanation = '## 注意力机制的直觉\n\n注意力让模型按当前查询为上下文片段分配权重。查询与各项的键得到匹配分数，归一化后加权汇总这些项的值。\n\n例子：在「小李把书借给小王，因为他忘带了」里，查询「他」可以更关注人物和事件。权重能帮助观察模型的处理过程，单独一个权重还不足以证明模型的推理过程。';
  starter.questions[0] = {
    id: 'q1', kind: 'choice', prompt: '注意力的输出通常怎样得到？', revision: 1, correctIndex: 1,
    options: ['从词表随机抽一个词', '把归一化的匹配权重作用到各项的值并汇总', '仅取序列的最后一个值'],
    explanation: '查询与键的匹配分数被归一化，再以其为权重汇总各项的值。',
  };
  const lessons = [starter];
  const generations = new Map<string, string>();
  const attempts = new Map<string, { signature: string; result: DemoAttempt }>();
  const wrong = new Map<string, WrongAnswer>();
  const first: DemoAttempt = {
    id: uid(), lessonId: starter.id, questionId: 'q1', questionRevision: 1,
    question: publicQuestion(starter.questions[0]), answer: { choiceIndex: 0 }, score: 0, passed: false,
    feedback: '再比较匹配分数和输出值的作用。', method: 'exact', correctIndex: 1,
    explanation: starter.questions[0].explanation, createdAt: stamp(-152),
  };
  starter.attempts.push(first);
  updateWrong(starter, starter.questions[0], first);

  function updateWrong(lesson: DemoLesson, question: DemoQuestion, attempt: DemoAttempt) {
    const key = lesson.id + ':' + question.id;
    const previous = wrong.get(key);
    if (attempt.passed && !previous) return;
    wrong.set(key, {
      lessonId: lesson.id, questionId: question.id, title: lesson.title, question: publicQuestion(question), lastAttempt: attempt,
      wrongCount: (previous?.wrongCount ?? 0) + Number(!attempt.passed),
      reviewCount: (previous?.reviewCount ?? 0) + Number(Boolean(previous)),
      resolved: attempt.passed, updatedAt: attempt.createdAt,
    });
  }
  function grade(body: Body) {
    const id = string(body.id), lessonId = string(body.lessonId), questionId = string(body.questionId);
    const answer = object(body.answer);
    const signature = JSON.stringify([lessonId, questionId, body.questionRevision, answer]);
    const previous = attempts.get(id);
    if (previous) return previous.signature === signature ? json({ attempt: previous.result }) : fail(409, '这个答题编号已用于另一份答案。');
    const lesson = lessons.find((item) => item.id === lessonId);
    const question = lesson?.questions.find((item) => item.id === questionId);
    if (!lesson || !question) return fail(404, '题目不存在。');
    if (lesson.readyAt > Date.now()) return fail(409, '练习正在生成。');
    if (body.questionRevision !== undefined && body.questionRevision !== question.revision)
      return fail(409, '题目已更新，请刷新。');
    const choice = question.kind === 'choice';
    const choiceIndex = integer(answer.choiceIndex, -1, 0, (question.options?.length ?? 0) - 1);
    const text = string(answer.text).trim();
    if (!id || (choice ? choiceIndex === -1 : !text || text.length > 6000)) return fail(400, '请填写有效答案。');
    const keywords = ['条件', '例子', '反例'];
    const score = choice ? choiceIndex === question.correctIndex ? 100 : 0 : Math.round(keywords.filter((word) => text.includes(word)).length / keywords.length * 100);
    const passed = score >= 60;
    const result: DemoAttempt = {
      id, lessonId, questionId, questionRevision: question.revision,
      question: { prompt: question.prompt, options: question.options },
      answer: choice ? { choiceIndex } : { text }, score, passed, method: choice ? 'exact' : 'ai',
      feedback: passed ? '已通过这道演示练习。' : choice ? '请对照讲解和正确选项后再试。' : '请补充适用条件、例子和反例。',
      ...(choice ? { correctIndex: question.correctIndex } : { referenceAnswer: question.referenceAnswer, rubric: question.rubric }),
      explanation: question.explanation, createdAt: stamp(),
    };
    lesson.attempts.push(result);
    attempts.set(id, { signature, result });
    updateWrong(lesson, question, result);
    return json({ attempt: result }, 201);
  }
  function page<T>(items: T[], cursor: string | null, size: number, key: (item: T) => string) {
    const index = cursor ? items.findIndex((item) => key(item) === cursor) : -1;
    if (cursor && index < 0) return null;
    const rows = items.slice(index + 1, index + size + 1);
    return { rows, next: items.length > index + size + 1 ? key(rows[rows.length - 1]) : null };
  }
  return (path, method, body, url) => {
    const base = '/api/learning';
    if (path === base + '/settings' && method === 'GET') return json({ maxQuestions: maximum });
    if (path === base + '/settings' && method === 'PUT') {
      const next = integer(body.maxQuestions, 0, 1, 200);
      if (!next) return fail(400, '练习总上限必须为 1 至 200。');
      maximum = next;
      return json({ maxQuestions: maximum });
    }
    if (path === base + '/lessons' && method === 'GET') {
      const result = page(lessons, url.searchParams.get('before'), 100, (item) => item.id);
      return result ? json({ lessons: result.rows.map((lesson) => lessonView(lesson)), next: result.next }) : fail(404, '学习记录游标不存在。');
    }
    if (path === base + '/wrong' && method === 'GET') {
      const include = url.searchParams.get('resolved') === 'include';
      const rows = [...wrong.values()].filter((item) => include || !item.resolved).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const result = page(rows, url.searchParams.get('before'), 200, (item) => item.lastAttempt.id);
      return result ? json({ items: result.rows, next: result.next }) : fail(404, '错题记录已变化，请刷新后继续。');
    }
    const match = /^\/api\/learning\/lessons\/([^/]+)$/.exec(path);
    if (match && method === 'GET') {
      const lesson = lessons.find((item) => item.id === match[1]);
      return lesson ? json({ lesson: lessonView(lesson, true) }) : fail(404, '学习记录不存在。');
    }
    if (path === base + '/lessons' && method === 'POST') {
      const id = string(body.id), topic = string(body.topic).trim(), level = string(body.level);
      const choices = integer(body.choiceCount, -1, 0, 200), shorts = integer(body.shortCount, -1, 0, 200);
      if (!id || topic.length < 2 || topic.length > 2000 || !['beginner', 'intermediate', 'advanced'].includes(level) ||
          choices < 0 || shorts < 0 || choices + shorts < 1 || choices + shorts > maximum)
        return fail(400, '请输入主题及有效题量。');
      if (body.source !== undefined && body.source !== 'explore') return fail(400, '未知的课程来源。');
      const signature = JSON.stringify([topic, level, choices, shorts, body.background, body.source]);
      const previous = lessons.find((item) => item.id === id);
      if (previous) {
        if (generations.get(id) !== signature) return fail(409, '同一编号已用于另一项学习请求。');
        const lesson = lessonView(previous, true);
        return json({ lesson }, lesson.status === 'ready' ? 200 : 202);
      }
      const lesson = makeLesson(id, topic, level, choices, shorts);
      if (body.source === 'explore') lesson.source = 'explore';
      if (typeof body.background === 'boolean') lesson.background = body.background;
      if (body.background === true) lesson.readyAt = Date.now() + 900;
      lessons.unshift(lesson);
      generations.set(id, signature);
      return json({ lesson: lessonView(lesson, true) }, body.background ? 202 : 201);
    }
    if (path === base + '/attempts' && method === 'POST') return grade(body);
    return undefined;
  };
}

type DemoIdentity = Pick<User, 'id' | 'username' | 'displayName'> &
  Partial<Pick<User, 'bio' | 'city' | 'createdAt'>> & { role?: string; avatar?: string };

function createSocialDemo(identity?: DemoIdentity): Route {
  const me: User = {
    id: identity?.id ?? 'u_demo_zihao', username: identity?.username ?? 'zihao',
    displayName: identity?.displayName ?? '张子豪', bio: identity?.bio ?? '', city: identity?.city ?? '',
    createdAt: identity?.createdAt ?? stamp(-4320), role: identity?.role === 'member' ? 'member' : 'owner',
  };
  const makeContact = (username: string, displayName: string, bio: string): User => ({
    id: uid(), username, displayName, bio, city: '', createdAt: stamp(-4320), role: 'member',
  });
  const designer = makeContact('xiaolin', '小林', '整理工作台与移动交互。');
  const researcher = makeContact('moran', '莫然', '记录复现实验和讨论要点。');
  const incomingPeer = makeContact('chenyu', '陈雨', '负责演示资料和验收记录。');
  const outgoingPeer = makeContact('zhouping', '周平', '关注项目交付。');
  const availablePeer = makeContact('tangning', '唐宁', '整理测试清单。');
  const people = [designer, researcher, incomingPeer, outgoingPeer, availablePeer];
  const relations = new Map<string, 'accepted' | 'incoming' | 'outgoing'>([
    [designer.id, 'accepted'], [researcher.id, 'accepted'], [incomingPeer.id, 'incoming'], [outgoingPeer.id, 'outgoing'],
  ]);
  const messages: DirectMessage[] = [];
  const reads = new Map<string, number>();
  let seq = 0;
  function message(senderId: string, recipientId: string, content: string, date: string, id = uid()) {
    messages.push({ seq: ++seq, id, senderId, recipientId, content, createdAt: date });
  }
  message(designer.id, me.id, '手机端走查记录已经整理好了，下一次评审前可以一起核对。', stamp(-75));
  message(me.id, designer.id, '收到。我先把反馈归到发布演练项目。', stamp(-68));
  message(designer.id, me.id, '好的，分享入口和焦点恢复这两项请一起看。', stamp(-40));
  message(researcher.id, me.id, '我留了一版模型评测笔记，欢迎补充实验条件。', stamp(-31));
  reads.set(designer.id, 1);
  let ownLocation: LocationShare | null = null;
  const thread = (peer: string) => messages.filter((item) =>
    (item.senderId === me.id && item.recipientId === peer) || (item.senderId === peer && item.recipientId === me.id));
  const unread = (peer: string) => thread(peer).filter((item) => item.senderId === peer && item.seq > (reads.get(peer) ?? 0)).length;
  const requests = (status: 'incoming' | 'outgoing') => people.filter((person) => relations.get(person.id) === status)
    .map(({ id, username, displayName }) => ({ id, username, displayName }));
  const accepted = () => people.filter((person) => relations.get(person.id) === 'accepted');
  return (path, method, body, url) => {
    const base = '/api/social';
    if (path === base + '/overview' && method === 'GET') {
      const contacts = accepted().map((person) => {
        const latest = thread(person.id).at(-1);
        return { ...person, unread: unread(person.id), latest: latest ? { content: latest.content, createdAt: latest.createdAt } : null };
      });
      return json({ me, contacts, incoming: requests('incoming'), outgoing: requests('outgoing'),
        locations: ownLocation && ownLocation.expiresAt > stamp() ? [ownLocation] : [],
      });
    }
    if (path === base + '/unread' && method === 'GET') return json({
      messages: accepted().reduce((sum, person) => sum + unread(person.id), 0), requests: requests('incoming').length,
    });
    if (path === base + '/contacts' && method === 'POST') {
      const username = string(body.username).trim().toLowerCase();
      const person = people.find((item) => item.username === username);
      if (!person) return fail(404, '演示联系人未找到，可试用 tangning。');
      if (relations.has(person.id)) return fail(409, '该联系人已有申请或已经添加。');
      relations.set(person.id, 'outgoing');
      return json({ ok: true }, 201);
    }
    const contact = /^\/api\/social\/contacts\/([^/]+)$/.exec(path);
    if (contact && (method === 'POST' || method === 'DELETE')) {
      const peer = contact[1];
      if (method === 'DELETE') {
        if (!relations.delete(peer)) return fail(404, '联系人关系不存在。');
      } else {
        if (relations.get(peer) !== 'incoming' || typeof body.accept !== 'boolean') return fail(409, '没有可处理的申请。');
        if (body.accept) relations.set(peer, 'accepted');
        else relations.delete(peer);
      }
      return json({ ok: true });
    }
    const messageRoute = /^\/api\/social\/messages\/([^/]+)(\/read)?$/.exec(path);
    if (messageRoute && ((!messageRoute[2] && method === 'GET') || method === 'POST')) {
      const peer = messageRoute[1];
      if (relations.get(peer) !== 'accepted') return fail(403, '只有已添加的联系人可以聊天。');
      if (messageRoute[2]) {
        const through = integer(body.through, -1, 0, Number.MAX_SAFE_INTEGER);
        if (through < 0 || (through && !thread(peer).some((item) => item.seq === through)))
          return fail(400, '已读位置不属于此对话。');
        reads.set(peer, Math.max(reads.get(peer) ?? 0, through));
        return json({ unread: unread(peer) });
      }
      if (method === 'GET') {
        const before = integer(url.searchParams.get('before'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
        return json({ messages: thread(peer).filter((item) => item.seq < before).slice(-100) });
      }
      const id = string(body.id), content = string(body.content).trim();
      if (!id || !content || content.length > 5000) return fail(400, '请输入有效的消息。');
      const old = messages.find((item) => item.senderId === me.id && item.id === id);
      if (old && (old.recipientId !== peer || old.content !== content)) return fail(409, '该消息编号已用于其他内容。');
      if (!old) message(me.id, peer, content, stamp(), id);
      return json({ messages: thread(peer).slice(-100) }, 201);
    }
    if (path === base + '/location' && method === 'POST') {
      const ttl = body.ttlMinutes;
      if (ttl !== 15 && ttl !== 60) return fail(400, '分享时长无效。');
      // Use fixed demonstration coordinates even when a client passes device coordinates.
      ownLocation = { userId: me.id, latitude: 31.23, longitude: 121.47, accuracy: 1000, updatedAt: stamp(), expiresAt: stamp(ttl) };
      return json({ ok: true });
    }
    if (path === base + '/location' && method === 'DELETE') {
      ownLocation = null;
      return json({ ok: true });
    }
    return undefined;
  };
}

export function createDemoModules(identity?: DemoIdentity, draftMail?: DraftMail): Route {
  const routes = [
    createWorkbenchDemo(), createMailDemo(draftMail), createInvestmentDemo(), createLearningDemo(),
    createSocialDemo(identity), createRadarDemo(),
  ];
  return (path, method, body, url) => {
    for (const route of routes) {
      const response = route(path, method.toUpperCase(), body, url);
      if (response) return response;
    }
    return undefined;
  };
}

import type { DemoBody } from './full-demo-runtime.ts';
import type { PiTurn } from './types';
import type { PiTask } from './pi-tasks';
import type { UnifiedConversation } from './UnifiedConversations';
import { z } from 'zod';

const workspace = { id: 'demo-workspace', name: '星屿演示工作区', path: '/demo/astral-hub' };
const target = { origin: 'server', projectId: workspace.id, projectName: workspace.name, label: workspace.name, online: true };
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const stamp = () => new Date().toISOString();
const lines = new TextEncoder();
const json = (body: unknown, status = 200) => Response.json(body, { status });
const missing = () => json({ error: '此演示对话或任务不存在。' }, 404);
const forkInput = z.strictObject({ id: z.uuid(), turnId: z.uuid(), position: z.enum(['before', 'after']) });

function wait(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export type DemoMaterials = { room: string; bookmark: string };
export function createDemoPi(materials?: DemoMaterials) {
  const conversations = new Map<string, UnifiedConversation>();
  const histories = new Map<string, PiTurn[]>();
  const closed = new Set<string>();
  const branches = new Map<string, {
    branch: { conversationId: string; turnId: string; position: 'before' | 'after' };
    draft: { input: string; attachments: NonNullable<PiTurn['attachments']> };
  }>();
  const tasks = new Map<string, PiTask>();
  const mailDrafts = new Map<string, { signature: string; output: string }>();
  const events: { seq: number; taskId: string; event: { type: 'task'; task: PiTask } }[] = [];
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let cursor = 0;
  let defaultProjectId: string | null = workspace.id;

  function createConversation(body: DemoBody) {
    const id = text(body.id) || crypto.randomUUID();
    const existing = conversations.get(id);
    if (existing) return existing;
    const selected = body.target as { projectId?: string | null } | undefined;
    const projectId = selected?.projectId ?? (text(body.projectId) || defaultProjectId);
    const access = body.access === 'edit' ? 'edit' : 'read';
    const active: UnifiedConversation['active'] = {
      origin: 'server',
      nativeId: id,
      runtime: { backend: 'pi', location: 'server', deviceId: null, connectionId: null, projectId, sessionKey: id },
    };
    const value: UnifiedConversation = {
      id, title: text(body.title, '新对话'), updatedAt: stamp(), projectId, access,
      active, segments: [active], runState: { busy: false, label: '' },
    };
    conversations.set(id, value);
    histories.set(id, []);
    return value;
  }

  const seeded = createConversation({ id: crypto.randomUUID(), title: '星屿演示项目回顾' });
  histories.get(seeded.id)?.push({
    id: crypto.randomUUID(),
    seq: 1,
    input: '用三句话介绍这个演示工作区。',
    output: '这里可以使用助手整理资料，并在探索里分支追问。工作台汇总任务与日程。你可以创建一个新对话试试流式回复。',
    createdAt: seeded.updatedAt,
    access: 'read',
    projectId: workspace.id,
    attachments: [], artifacts: [], tools: [], timeline: [],
  });

  // Optional reading sample inside the real PA. All files live in this
  // router, never in the visitor's storage or the server's file area.
  const fieldNote = '河岸观察笔记 · 合成样例\n\n06:40 木桥集合，沿北岸步行至芦苇滩。\n07:20 在观景台汇合，核对观察记录。\n如遇雨，改在桥边长廊写生。';
  const note = { id: crypto.randomUUID(), name: '河岸观察笔记.md', bytes: lines.encode(fieldNote).length };
  const draftText = '出发前的草稿 · 合成样例\n\n想去芦苇滩，集合时间和下雨时的路线还没定。';
  const draft = { id: crypto.randomUUID(), name: note.name, bytes: lines.encode(draftText).length };
  if (materials) {
    const room = createConversation({id: materials.room, title: '周末的河岸观察'});
    const pairs = [
      ['周末想慢慢走一段，去哪儿好？','可以沿北岸去芦苇滩，清晨水面很安静。'],
      ['我们从哪儿出发？','建议在木桥集合，过桥后沿北岸往东走。'],
      ['我带上什么？','带上望远镜、记录本和水，留一只手拿相机。'],
      ['两人一组怎么分工？','一人观察，一人记录，到下一站交换。'],
      ['在哪里碰头？','07:20 在观景台汇合，先核对观察记录。'],
      ['如果下雨呢？','改去木桥边的长廊，在那里能看见整片水面。'],
      ['把路线和集合时间放在一起吧。','路线和时间整理在《河岸观察笔记》里了。'],
      ['我怕错过集合，把最要紧的一句留给我。','06:40 木桥集合，沿北岸走到芦苇滩。'],
    ];
    histories.set(room.id, pairs.map(([input,output],i)=>({
      id: i===pairs.length-1 ? materials.bookmark : crypto.randomUUID(),
      seq: i+1, input, output, createdAt: new Date(Date.now()-(pairs.length-i)*60000).toISOString(),
      attachments: i===1 ? [draft] : [],
      artifacts: i===6 ? [note] : [],
    })));
  }

  function publish(task: PiTask) {
    tasks.set(task.id, task);
    events.push({ seq: ++cursor, taskId: task.id, event: { type: 'task', task } });
    if (events.length > 400) events.shift();
  }

  function draftMail(body: DemoBody) {
    const id = text(body.id), conversationId = text(body.conversationId);
    const instruction = text(body.instruction).trim();
    if (!id || !conversationId || !instruction || instruction.length > 1800)
      return json({ error: '请填写有效的起草要求。' }, 400);
    const subject = text(body.subject).trim();
    const draft = text(body.text).trim();
    const signature = JSON.stringify([conversationId, instruction, body.to, body.subject, body.text, body.reply]);
    if (conversations.has(conversationId) || (tasks.has(id) && mailDrafts.get(id)?.signature !== signature))
      return json({ error: '起草请求与原任务不一致。' }, 409);
    const content = draft || (subject ? '想和你确认一下「' + subject + '」的进展。' : '想和你核对一下下一步安排。');
    const output = /简短|简洁/.test(instruction)
      ? '你好，' + content + '\n\n谢谢！'
      : '你好，\n\n' + content + '\n\n如有需要补充的信息，请告诉我。谢谢！';
    mailDrafts.set(id, { signature, output });
    return json({ task: start({ id, conversationId, input: instruction }) }, 202);
  }

  function start(body: DemoBody) {
    const id = text(body.id) || crypto.randomUUID();
    const previous = tasks.get(id);
    if (previous) return previous;
    // The mail helper uses Pi task events, without adding mail to ordinary conversations.
    const conversation = mailDrafts.has(id) ? undefined :
      createConversation({ id: body.conversationId, projectId: body.projectId, access: body.access });
    const now = stamp();
    const task: PiTask = {
      id, conversationId: conversation?.id ?? text(body.conversationId), input: text(body.input),
      projectId: conversation?.projectId ?? null, access: conversation?.access ?? 'read',
      attachments: [], mode: 'queue', parentId: null,
      status: 'running', revision: 1, createdAt: now, startedAt: now, lastActivityAt: now,
      output: '', thinking: '', tools: [], timeline: [], phase: '正在回复', compacting: false,
    };
    if (conversation) conversation.runState = { busy: true, label: '正在回复' };
    publish(task);
    pending.set(id, setTimeout(() => advance(id, false), 160));
    return task;
  }

  function answer(input: string) {
    return `已收到「${input}」。我会把问题拆成目标、已有证据和下一步。如果需要深入比较，打开「探索」并将关键句加入待消化。`;
  }

  function advance(id: string, done: boolean) {
    const task = tasks.get(id);
    if (!task || task.status !== 'running') return;
    const value = mailDrafts.get(id)?.output ?? answer(task.input);
    if (!done) {
      publish({ ...task, output: value.slice(0, Math.ceil(value.length / 2)), revision: task.revision + 1, lastActivityAt: stamp() });
      pending.set(id, setTimeout(() => advance(id, true), 210));
      return;
    }
    pending.delete(id);
    if (mailDrafts.has(id)) {
      const finishedAt = stamp();
      publish({ ...task, output: value, status: 'done', phase: '', revision: task.revision + 1,
        finishedAt, lastActivityAt: finishedAt });
      return;
    }
    const conversation = conversations.get(task.conversationId);
    if (!conversation) return;
    const turns = histories.get(task.conversationId)!;
    const finishedAt = stamp();
    turns.push({
      id, seq: turns.length + 1, input: task.input, output: value, createdAt: task.createdAt,
      projectId: task.projectId, access: task.access, attachments: [], artifacts: [], tools: [], timeline: [],
    });
    conversation.updatedAt = finishedAt;
    conversation.runState = { busy: false, label: '' };
    if (conversation.title === '新对话' && task.input) conversation.title = task.input.slice(0, 38);
    publish({ ...task, output: value, status: 'done', phase: '', revision: task.revision + 1, finishedAt, lastActivityAt: finishedAt });
  }

  function cancel(id: string) {
    const task = tasks.get(id);
    if (!task) return;
    if (task.status !== 'running') return task;
    clearTimeout(pending.get(id));
    pending.delete(id);
    const conversation = conversations.get(task.conversationId);
    if (conversation) conversation.runState = { busy: false, label: '' };
    const stopped = { ...task, status: 'cancelled', revision: task.revision + 1, phase: '', finishedAt: stamp() };
    publish(stopped);
    return stopped;
  }

  function stream(task: PiTask, signal?: AbortSignal) {
    let cancelled = false;
    return new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown) => controller.enqueue(lines.encode(JSON.stringify(event) + '\n'));
        try {
          send({ type: 'response_start' });
          let offset = 0;
          while (!cancelled) {
            const entry = tasks.get(task.id);
            if (!entry) break;
            if (entry.output.length > offset) {
              send({ type: 'text_delta', delta: entry.output.slice(offset) });
              offset = entry.output.length;
            }
            if (entry.status === 'done') {
              send({ type: 'done', turn: histories.get(task.conversationId)?.find(({ id }) => id === task.id), task: entry });
              break;
            }
            if (entry.status !== 'running') {
              send({ type: 'error', error: '演示任务已停止。' });
              break;
            }
            await wait(55, signal);
          }
          if (!cancelled) controller.close();
        } catch (error) {
          if (!cancelled) controller.error(error);
        }
      },
      cancel() { cancelled = true; },
    }), { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  const list = (archived = false) => [...conversations.values()]
    .filter((item) => archived || !item.archivedAt)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const route = (path: string, method: string, body: DemoBody, url: URL, signal?: AbortSignal): Response | Promise<Response> | undefined => {
    if (materials && method === 'GET' && path.startsWith('/api/pi/conversations/'+materials.room+'/files/')) {
      if (!conversations.has(materials.room)) return missing();
      const id = path.slice(('/api/pi/conversations/'+materials.room+'/files/').length);
      if (id !== note.id && id !== draft.id) return missing();
      return new Response(id === note.id ? fieldNote : draftText,{headers:{'Content-Type':'text/markdown; charset=utf-8','Cache-Control':'no-store'}});
    }
    if (path === '/api/pi/status') return json({ available: true, model: 'astral-demo', nativeSessions: true, streaming: true, attachments: false });
    if (path === '/api/pi/projects') return json({ projects: [workspace] });
    if (path === '/api/pi/skills') return json({ skills: [] });
    if (path === '/api/pi/preferences' || path === '/api/assistant/preferences') {
      if (method !== 'GET' && Object.hasOwn(body, 'defaultProjectId'))
        defaultProjectId = typeof body.defaultProjectId === 'string' ? body.defaultProjectId : null;
      return json({ preferences: { defaultProjectId } });
    }
    if (path === '/api/assistant/targets') return json({ targets: [target] });
    if (path === '/api/assistant/project-management') return json({ projects: [], computers: [] });
    if (path === '/api/agent/remote/status') return json({ available: false, chatAvailable: false, connections: [] });
    if (path === '/api/agent/remote/connections') return json({ connections: [] });
    if (path === '/api/relay/devices') return json({ devices: [] });
    if (path === '/api/relay/projects') return json({ projects: [], devices: [] });
    if (path === '/api/relay/jobs') return json({ jobs: [], cursor: 0 });

    if (path === '/api/pi/conversations' || path === '/api/assistant/conversations') {
      if (method === 'POST') return json({ conversation: createConversation(body) }, 201);
      return json({ conversations: list(url.searchParams.get('archived') === 'include'), targets: [target] });
    }
    if (path === '/api/pi/tasks' && method === 'GET') {
      // Match the server's snapshot window. Keep older task receipts in the
      // simulator so a retry of an old submission still replays its result.
      const all = [...tasks.values()];
      const active = (task: PiTask) => pending.has(task.id);
      return json({ tasks: [...all.filter(active), ...all.filter(task => !active(task)).slice(-100)], cursor });
    }
    if (path === '/api/pi/tasks/updates') {
      const after = Number(url.searchParams.get('after') ?? 0);
      return wait(cursor > after ? 20 : 650, signal).then(() =>
        json({ events: events.filter((event) => event.seq > after), cursor }));
    }
    if (method === 'POST' && ['/api/pi/submissions', '/api/pi/tasks', '/api/pi/message'].includes(path)) {
      if (mailDrafts.has(text(body.id))) return json({ error: '任务编号已使用。' }, 409);
      if (!text(body.input).trim()) return json({ error: '请输入要发送的消息。' }, 400);
      const task = start(body);
      return path.endsWith('/message') ? stream(task, signal) : json({ task }, 202);
    }
    const taskRoute = /^\/api\/pi\/tasks\/([^/]+)$/.exec(path);
    if (taskRoute) {
      const task = method === 'DELETE' ? cancel(taskRoute[1]) : tasks.get(taskRoute[1]);
      return task ? json({ task }) : missing();
    }
    const route = /^\/api\/(?:pi|assistant)\/conversations\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (!route) return;
    const [, id, action] = route;
    const conversation = conversations.get(id);
    if (action === 'context') return json({ context: null });
    // The command palette also inspects unsent conversations. Looking up
    // available commands must not create an empty conversation in the list.
    if (action === 'inspect' && method === 'POST' && path.startsWith('/api/pi/')) {
      if (closed.has(id)) return missing();
      if (conversation && conversation.projectId !== (body.projectId ?? null))
        return json({ error: '对话的项目不一致。' }, 409);
      return json({ commands: [], context: null, sessionContext: null });
    }
    if (!conversation && path.startsWith('/api/pi/') && !action && method === 'GET')
      return json({ conversation: null, turns: [], hasMore: false, sessionContext: null });
    if (!conversation) return missing();
    const turns = histories.get(id) ?? [];
    if (action === 'cancel') {
      for (const task of tasks.values()) if (task.conversationId === id) cancel(task.id);
      return json({ ok: true });
    }
    if (action === 'compact') return json({ conversation, turns, sessionContext: null });
    if (action === 'fork' && method === 'POST') {
      const parsed = forkInput.safeParse(body);
      if (!parsed.success) return json({ error: '分支编号或位置无效。' }, 400);
      const { id: destination, turnId, position } = parsed.data;
      const prior = branches.get(destination);
      if (prior) {
        const source = prior.branch;
        if (source.conversationId !== id || source.turnId !== turnId || source.position !== position)
          return json({ error: '分支编号已存在不同来源。' }, 409);
        // Replaying a lost response must not rebuild or truncate the branch.
        return json({ conversation: conversations.get(destination), ...prior }, 201);
      }
      if (closed.has(destination) || conversations.has(destination))
        return json({ error: '目标对话已存在或已删除。' }, 409);
      const index = turns.findIndex(turn => turn.id === turnId);
      const turn = turns[index];
      const running = tasks.get(turnId);
      if (!turn && (!running || running.conversationId !== id || running.parentId)) return missing();
      if (!turn && position === 'after')
        return json({ error: '请等待这条回复完成，或从问题处编辑并分支。' }, 409);
      const original = turn ?? running!;
      const selected = turn ? turns.slice(0, index + (position === 'after' ? 1 : 0))
        : turns.filter(row => row.createdAt < original.createdAt);
      const branch = createConversation({ id: destination, title: '对话分支 · ' + conversation.title,
        projectId: original.projectId, access: original.access });
      histories.set(destination, structuredClone(selected).map(row => ({ ...row, id: crypto.randomUUID() })));
      const receipt = {
        branch: { conversationId: id, turnId, position },
        draft: position === 'before'
          ? { input: original.input, attachments: structuredClone(turn?.attachments ?? []) }
          : { input: '', attachments: [] },
      };
      branches.set(destination, receipt);
      return json({ conversation: branch, ...receipt }, 201);
    }
    if (action) return;
    if (method === 'PATCH') {
      if (typeof body.title === 'string') conversation.title = body.title;
      if (typeof body.pinned === 'boolean') conversation.pinnedAt = body.pinned ? stamp() : null;
      if (typeof body.archived === 'boolean') conversation.archivedAt = body.archived ? stamp() : null;
      conversation.updatedAt = stamp();
      return json({ conversation });
    }
    if (method === 'DELETE') {
      for (const task of tasks.values()) if (task.conversationId === id) cancel(task.id);
      conversations.delete(id);
      histories.delete(id);
      branches.delete(id);
      closed.add(id);
      return json({ ok: true });
    }
    const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) return json({ error: '历史页位置无效。' }, 400);
    const earlier = turns.filter(turn => (turn.seq ?? 0) < before);
    return json({ conversation, turns: earlier.slice(-50), hasMore: earlier.length > 50, sessionContext: null });
  };
  return Object.assign(route, { draftMail, list });
}

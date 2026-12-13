// An in-memory DPH host for the real Work components. Never opens a connection.
import { parseDshPrompt } from '../../shared/dsh-prompt.mjs';
import { runState } from '../../shared/run-state.mjs';
import type { ChatFile } from './chat-file-transport';
import type { UnifiedConversation } from './UnifiedConversations';
import type { DemoBody } from './full-demo-runtime';

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const missing = () => json({ error: '当前演示中找不到这项记录。' }, 404);
const conflict = () => json({ error: '编号已用于另一项操作。' }, 409);
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const valid = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const assistant = '/api/assistant/conversations';
const remote = '/api/agent/remote';
type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: number;
  thinking: string;
  rpcId: string;
};
type Action = { id: string; kind: 'prompt'; state: 'running' | 'done' | 'cancelled' };
type WorkRoom = {
  item: UnifiedConversation;
  messages: Message[];
  actions: Action[];
  inputs: Record<string, ChatFile[]>;
  cursor: number;
  timer?: ReturnType<typeof setTimeout>;
};
export function createDemoWork(legacy: (archived?: boolean) => UnifiedConversation[]) {
  const host = { deviceId: uuid(), name: '星屿演示主机', location: 'computer' as const };
  const workspace = { id: uuid(), name: '星屿演示工作区' };
  const connection = { id: uuid(), name: '离线 DPH 演示', state: 'ready', host };
  const target = {
    origin: 'remote',
    projectId: workspace.id,
    connectionId: connection.id,
    hostId: host.deviceId,
    locationName: host.name,
    location: host.location,
    projectName: workspace.name,
    online: true,
  };
  const rooms = new Map<string, WorkRoom>();
  const creationIds = new Map<string, string>();
  const stops = new Map<string, string>();
  const operations = new Map<string, { room: WorkRoom; signature: string }>();
  const files = new Map<string, { room: WorkRoom; file: ChatFile; blob: Blob }>();
  const deleted = new Set<string>();
  const legacyChanges = new Map<string, UnifiedConversation>();
  const list = () =>
    [
      ...legacy(true)
        .filter((c) => !rooms.has(c.id))
        .map((c) => legacyChanges.get(c.id) ?? c),
      ...[...rooms.values()].map((r) => r.item),
    ].filter((c) => !deleted.has(c.id));
  const active = (id: string) => [...rooms.values()].find((r) => r.item.active.nativeId === id);
  const validTarget = (t?: Partial<typeof target>) =>
    t?.origin === target.origin && t.connectionId === connection.id && t.projectId === workspace.id;
  function create(id: string, source?: UnifiedConversation) {
    const nativeId = uuid();
    const ref: UnifiedConversation['active'] = {
      nativeId,
      origin: 'remote',
      runtime: {
        backend: 'dsh',
        location: 'computer',
        deviceId: host.deviceId,
        connectionId: connection.id,
        projectId: workspace.id,
        sessionKey: nativeId,
      },
    };
    const item: UnifiedConversation = {
      ...source,
      id,
      active: ref,
      segments: [...(source?.segments ?? []), ref],
      title: source?.title || '新 DPH 对话',
      updatedAt: now(),
      projectId: workspace.id,
      runState: { busy: false, label: '已就绪' },
    };
    const room: WorkRoom = { item, actions: [], messages: [], inputs: {}, cursor: 0 };
    rooms.set(id, room);
    return room;
  }
  function snapshot(r: WorkRoom) {
    const id = r.item.active.nativeId;
    const status = r.actions.at(-1)?.state ?? 'done';
    const phase = status === 'running' ? '正在整理' : '';
    return {
      id,
      sessionId: id,
      title: r.item.title,
      updatedAt: r.item.updatedAt,
      connectionId: connection.id,
      projectId: workspace.id,
      state: 'ready',
      status,
      phase,
      stopPending: false,
      error: '',
      connection: 'connected',
      messages: r.messages,
      queue: [],
      inputs: r.inputs,
      cursor: r.cursor,
      tools: [],
      interactions: [],
      uiRequests: [],
      actions: r.actions,
      hasMore: false,
      runState: runState(status, phase),
      appTools: { available: true, enabled: true, tasks: [] },
    };
  }
  function end(r: WorkRoom, op: Action, reply: string) {
    if (op.state !== 'running') return;
    const answer = r.messages.at(-1)!;
    answer.text = reply || '已停止本次演示回复。';
    op.state = reply ? 'done' : 'cancelled';
    clearTimeout(r.timer);
    r.item.runState = { busy: false, label: reply ? '已完成' : '已停止' };
    r.item.updatedAt = now();
    r.cursor++;
  }
  function prompt(r: WorkRoom, body: DemoBody) {
    let p;
    try {
      p = parseDshPrompt(body);
    } catch {
      return json({ error: '消息或附件格式不正确。' }, 400);
    }
    const signature = JSON.stringify(p);
    const prev = operations.get(p.id);
    if (prev) {
      if (prev.room !== r || prev.signature !== signature) return conflict();
      return json({ conversation: snapshot(r), operation: r.actions.find((op) => op.id === p.id) });
    }
    if (r.item.runState?.busy) return json({ error: '请等待上一条演示回复完成。' }, 409);
    const attached: ChatFile[] = [];
    for (const id of p.attachments) {
      const saved = files.get(id);
      if (!saved || saved.room !== r) return missing();
      attached.push(saved.file);
    }
    const op: Action = { id: p.id, kind: 'prompt', state: 'running' };
    operations.set(p.id, { room: r, signature });
    r.actions.push(op);
    r.inputs[p.id] = attached;
    const prefix = attached.length ? '已附上 ' + attached.length + ' 份材料。' : '';
    const text = prefix + '先核对交付范围，再逐项检查结果，最后记下仍需确认的事项。';
    const time = Date.now();
    r.messages.push(
      { id: uuid(), role: 'user', text: p.text, thinking: '', time, rpcId: p.id },
      { id: uuid(), role: 'assistant', text, thinking: '', time: time + 1, rpcId: p.id },
    );
    if (r.messages.length === 2 && r.item.segments.length === 1) r.item.title = p.text.slice(0, 42);
    r.item.updatedAt = now();
    r.item.runState = { busy: true, label: '正在整理' };
    r.cursor++;
    r.timer = setTimeout(
      () =>
        end(
          r,
          op,
          text +
            '\n\n**下一步** 记录「' +
            p.text.slice(0, 65) +
            '」的验收依据。如果需要深入比较，可以把问题带到探索。',
        ),
      520,
    );
    return json({ conversation: snapshot(r), operation: op }, 202);
  }
  return (req: Request, url: URL, body: DemoBody): Response | Promise<Response> | undefined => {
    const path = url.pathname,
      method = req.method;
    if (path === '/api/assistant/targets') return json({ targets: [target] });
    if (path === '/api/assistant/preferences') return json({ defaultBackend: 'dsh' });
    if (path === assistant && method === 'GET') {
      const entries = list()
        .filter((c) => !c.archivedAt || url.searchParams.get('archived') === 'include')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return json({
        conversations: entries,
        targets: [target],
        preferences: { defaultBackend: 'dsh' },
      });
    }
    const display = path.match(/^\/api\/assistant\/conversations\/([^/]+)(\/switch)?$/);
    if (method === 'POST' && (path === assistant || display?.[2])) {
      if (!validTarget(body.target as Partial<typeof target>))
        return json({ error: '请选择演示 DPH 工作区。' }, 400);
      if (!valid(body.id)) return json({ error: '缺少有效的对话编号。' }, 400);
      const id = display?.[1] ?? body.id;
      if (deleted.has(id)) return missing();
      const prior = rooms.get(id);
      if (creationIds.has(body.id)) {
        if (creationIds.get(body.id) !== path) return conflict();
        return prior ? json({ conversation: prior.item }) : missing();
      }
      if (prior) return conflict();
      const source = list().find((c) => c.id === id);
      if (display && !source) return missing();
      if (!display && source) return conflict();
      creationIds.set(body.id, path);
      return json({ conversation: create(id, source).item }, 201);
    }
    if (display && !display[2]) {
      const item = list().find((c) => c.id === display[1]);
      if (!item) return missing();
      if (method === 'PATCH') {
        if (typeof body.title === 'string' && body.title.trim()) item.title = body.title.trim();
        if (typeof body.pinned === 'boolean') item.pinnedAt = body.pinned ? now() : null;
        if (typeof body.archived === 'boolean') item.archivedAt = body.archived ? now() : null;
        item.updatedAt = now();
        if (!rooms.has(item.id)) legacyChanges.set(item.id, item);
      }
      if (method === 'DELETE') {
        const r = rooms.get(item.id);
        clearTimeout(r?.timer);
        if (r) for (const op of r.actions) operations.delete(op.id);
        if (r) for (const [key, v] of files) if (v.room === r) files.delete(key);
        deleted.add(item.id);
        rooms.delete(item.id);
        return json({ ok: true });
      }
      return json({ conversation: item });
    }
    if (path === remote + '/status')
      return json({ enabled: true, chatAvailable: true, reason: '', allowedOrigins: [] });
    if (path === remote + '/connections') return json({ connections: [connection] });
    if (path === remote + '/connections/' + connection.id + '/catalogue')
      return json({ host, workspaces: [workspace], sessions: [] });
    const base = remote + '/conversations';
    if (path === base) return json({ conversations: [...rooms.values()].map(snapshot) });
    if (!path.startsWith(base + '/')) return;
    const [id, kind, fileId] = path.slice(base.length + 1).split('/');
    const r = active(id);
    if (!r) return missing();
    if (!kind && method === 'GET') return json({ conversation: snapshot(r) });
    if (kind === 'extensions' && fileId === 'requests' && method === 'GET')
      return json({ pending: [], operations: [] });
    if (kind === 'controls')
      return json({
        controls: {
          model: null,
          models: null,
          permissions: null,
          permissionOptions: null,
          skills: null,
          terminal: null,
        },
      });
    if (kind === 'prompt' && method === 'POST') return prompt(r, body);
    if (kind === 'stop' && method === 'POST') {
      if (!valid(body.id)) return json({ error: '请提供停止请求编号。' }, 400);
      const prior = stops.get(body.id);
      if (prior && prior !== id) return conflict();
      if (!prior) {
        stops.set(body.id, id);
        const op = r.actions.at(-1);
        if (op) end(r, op, '');
      }
      return json({ conversation: snapshot(r), operation: { state: 'done' } });
    }
    if (kind === 'files') {
      if (!fileId && method === 'GET')
        return json({ files: [...files.values()].filter((f) => f.room === r).map((f) => f.file) });
      if (fileId && method === 'DELETE') {
        const stored = files.get(fileId);
        if (stored?.room !== r) return missing();
        if (Object.values(r.inputs).some((batch) => batch.some((f) => f.id === fileId)))
          return json({ error: '已提交附件随 DPH 历史保留。' }, 409);
        files.delete(fileId);
        return json({ ok: true });
      }
      if (fileId && method === 'GET') {
        const stored = files.get(fileId);
        return stored?.room === r ? new Response(stored.blob) : missing();
      }
      if (!fileId && method === 'POST') {
        const name = url.searchParams.get('name');
        if (!name || name.length > 160) return json({ error: '请检查文件名。' }, 400);
        return req.blob().then((blob) => {
          if (active(id) !== r) return missing();
          const file: ChatFile = {
            source: 'dsh',
            name,
            id: uuid(),
            bytes: blob.size,
          };
          files.set(file.id, { room: r, file, blob });
          return json({ file }, 201);
        });
      }
    }
    return missing();
  };
}

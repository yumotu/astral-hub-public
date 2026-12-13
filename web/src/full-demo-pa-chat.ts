import type { PaRoom, PaTurn } from './pa-chat';
import type { ChatFile } from './chat-file-transport';

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
const absent = () => json({ error: '对话或消息不存在。' }, 404);
const now = () => new Date().toISOString();

export function createDemoPaChat(delivery?: string | null) {
  const rooms = new Map<string, PaRoom>();
  const messages = new Map<string, PaTurn>();
  const files = new Map<string, { room: string; meta: ChatFile; blob: Blob }>();
  const history = (id: string) => [...messages.values()].filter((t) => t.conversationId === id);
  const configured = delivery !== 'unconfigured';
  function run(id: string) {
    const task = history(id).find((t) => t.status === 'queued' || t.status === 'running');
    if (!task || task.status === 'running') return;
    task.startedAt = now();
    task.status = 'running';
    task.revision++;
    const answer =
      '已收到「' +
      task.input +
      '」。先列出目标、已有证据和下一步。如果需要深入比较，打开「探索」并将关键句加入待消化。';
    setTimeout(() => {
      if (task.status !== 'running') return;
      task.output = answer.slice(0, Math.ceil(answer.length / 2));
      task.revision++;
      setTimeout(() => {
        if (task.status !== 'running') return;
        task.output = answer;
        task.status = 'done';
        task.finishedAt = now();
        task.revision++;
        run(id);
      }, 240);
    }, 170);
  }
  return (req: Request, url: URL, body: Record<string, unknown>) => {
    const m =
      /^\/api\/personal-agent\/(messages|conversations)(?:\/([^/]+)(?:\/(files)(?:\/([^/]+))?)?)?$/.exec(
        url.pathname,
      );
    if (!m) return;
    const [, kind, id, file, fileId] = m;
    const post = req.method === 'POST';
    if (delivery === 'unavailable') return json({ error: '星屿暂时不可用。' }, 503);
    if (kind === 'conversations') {
      if (!id) {
        if (!post) return json({ conversations: [...rooms.values()].reverse(), configured });
        const key = String(body.id),
          existing = rooms.get(key);
        if (existing) return json({ conversation: existing });
        const conversation: PaRoom = {
          id: key,
          backend: 'pa',
          title: '新对话',
          count: 0,
          createdAt: now(),
          updatedAt: now(),
        };
        rooms.set(key, conversation);
        return json({ conversation }, 201);
      }
      const room = rooms.get(id);
      if (!room) return absent();
      if (file) {
        if (fileId) {
          const saved = files.get(fileId);
          return saved?.room === id ? new Response(saved.blob) : absent();
        }
        if (!post) return absent();
        return req.blob().then((blob) => {
          const meta: ChatFile = {
            id: crypto.randomUUID(),
            source: 'pa',
            name: url.searchParams.get('name') || '附件',
            bytes: blob.size,
          };
          files.set(meta.id, { room: id, meta, blob });
          return json({ file: meta }, 201);
        });
      }
      const before = Number(url.searchParams.get('before') ?? room.count + 1);
      return json({
        conversation: room,
        tasks: history(id)
          .filter((t) => t.seq < before)
          .slice(-50),
      });
    }
    if (id) {
      const task = messages.get(id);
      if (!task) return absent();
      if (req.method === 'DELETE' && ['running', 'queued'].includes(task.status)) {
        task.status = 'cancelled';
        task.revision++;
        task.finishedAt = now();
        run(task.conversationId);
      }
      return json({ task });
    }
    if (!post) return absent();
    const room = rooms.get(String(body.conversationId));
    if (!room) return absent();
    if (!configured) return json({ error: '请先配置模型。' }, 503);
    if(typeof body.input!=='string'||!body.input.trim())return json({error:'请输入消息。'},400);
    const key = String(body.id),
      input = body.input,
      previous = messages.get(key);
    const attachments = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
    const thinkingLevel = body.thinkingLevel === 'high' ? 'high' : 'off';
    if (previous)
      return previous.conversationId === room.id &&
        previous.input === input &&
        previous.thinkingLevel === thinkingLevel &&
        JSON.stringify(attachments) === JSON.stringify(previous.attachments)
        ? json({ task: previous })
        : json({ error: '消息编号已用于其他内容。' }, 409);
    if (attachments.some((fid) => files.get(fid)?.room !== room.id)) return absent();
    if (delivery === 'interrupted') {
      delivery = null;
      return json({ error: '首次投递中断。' }, 503);
    }
    room.updatedAt = now();
    if (!room.count) room.title = input.slice(0, 70);
    const task: PaTurn = {
      id: key,
      backend: 'pa',
      seq: ++room.count,
      conversationId: room.id,
      input,
      mode: 'queue',
      projectId: null,
      parentId: null,
      access: 'read',
      thinkingLevel,
      attachments,
      attachmentFiles: attachments.map((fid) => files.get(fid)!.meta),
      status: 'queued',
      revision: 1,
      createdAt: now(),
      output: '',
      thinking: '',
      tools: [],
      phase: '',
      compacting: false,
    };
    messages.set(task.id, task);
    run(room.id);
    if (delivery === 'lost-receipt') {
      delivery = null;
      return json({ error: '已模拟回执中断。' }, 503);
    }
    return json({ task }, 202);
  };
}

import { z } from 'zod';
import { fail } from './accounts.mjs';
import { readUpload } from './files.mjs';
import { chatPrompt, localAnswer, localRequest } from './pa-chat-context.mjs';

const base = '/api/personal-agent/';
const uuid = z.string().uuid();
const create = z.object({ id: uuid }).strict();
const message = z
  .object({
    id: uuid,
    conversationId: uuid,
    input: z.string().max(16000),
    thinkingLevel: z.enum(['off', 'high']).default('off'),
    attachments: z.array(uuid).max(10).default([]),
  })
  .strict()
  .refine((p) => !!p.input.trim() || p.attachments.length > 0)
  .refine((p) => new Set(p.attachments).size === p.attachments.length);
const roomSpace = (user) => 'pa:rooms:' + user;
const receipts = (user) => 'pa:receipts:' + user;
const fileOwner = (user) => 'pa:files:' + user;
const roomKey = (user, id) => 'pa:messages:' + user + ':' + id;
const seqKey = (n) => String(n).padStart(12, '0');
const pending = ({ status }) => status === 'running' || status === 'queued';
const missing = () => fail(404, '对话或消息不存在。');
const viewFile = (file) => ({ ...file, source: 'pa' });
const presentRoom = ({ lease, ...item }) => item;

// Immutable (account, request) -> (room, sequence) pointers allow direct
// reconciliation after loss of a 202 and indexed pagination without new tables.
// The only copy of the text lives at (account, room, sequence).
export function createPaChat(db, { files, complete, now = Date.now }) {
  const find = db.prepare('SELECT data FROM private_records WHERE owner=? AND id=? AND deleted=0');
  const insert = db.prepare('INSERT INTO private_records(owner,id,data) VALUES(?,?,?)');
  const update = db.prepare(
    'UPDATE private_records SET data=? WHERE owner=? AND id=? AND deleted=0',
  );
  const latest = db.prepare(
    'SELECT data FROM private_records WHERE owner=? AND id<? AND deleted=0 ORDER BY id DESC LIMIT ?',
  );
  const list = db.prepare(
    "SELECT data FROM private_records WHERE owner=? AND deleted=0 ORDER BY json_extract(data,'$.updatedAt') DESC,rowid DESC",
  );
  const count = db.prepare('SELECT count(*) n FROM private_records WHERE owner=? AND deleted=0');
  const read = (key, id) => JSON.parse(find.get(key, id)?.data ?? 'null');
  const put = (key, id, item) => insert.run(key, id, JSON.stringify(item));
  const save = (key, id, item) => update.run(JSON.stringify(item), key, id);
  const at = () => new Date(now()).toISOString();
  const lanes = new Map();
  const live = new Map();
  const uploads = new Set();
  let closed = false;
  function atomic(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function room(user, id) {
    const record = read(roomSpace(user), id);
    if (!record) throw missing();
    return record;
  }
  function createRoom(user, { id }) {
    return atomic(() => {
      const key = roomSpace(user);
      const prior = read(key, id);
      if (prior) return [200, { conversation: presentRoom(prior) }];
      if (count.get(key).n >= 1000) throw fail(409, '对话数量已达上限。');
      const conversation = {
        id,
        backend: 'pa',
        title: '新对话',
        createdAt: at(),
        updatedAt: at(),
        count: 0,
      };
      put(key, id, conversation);
      return [201, { conversation }];
    });
  }
  function visible(key, record) {
    if (!pending(record)) return record;
    const current = live.get(key + ':' + record.id);
    if (current) return current.task;
    // A crash can leave a receipt without a final answer. Never replay it on
    // startup or because another client opened the transcript.
    if (record.expiresAt <= now())
      return { ...record, status: 'interrupted', phase: '上次会话已中断，未自动重发。' };
    return record;
  }
  function history(user, id, before, limit = 50) {
    const key = roomKey(user, id);
    return latest
      .all(key, seqKey(before), limit)
      .map((row) => visible(key, JSON.parse(row.data)))
      .reverse();
  }
  function lookup(user, id) {
    const link = read(receipts(user), id);
    if (!link) return null;
    const key = roomKey(user, link.conversationId);
    const record = read(key, seqKey(link.seq));
    if (!record || record.id !== id) throw missing();
    return visible(key, record);
  }
  // Only an explicit reader of this message waits. Cancelling a read or
  // switching rooms never aborts the underlying task.
  async function watch(user, task, after, res) {
    if (after === null) return task;
    const revision = z.coerce.number().int().nonnegative().safe().parse(after);
    const entry = live.get(roomKey(user, task.conversationId) + ':' + task.id);
    if (!entry || revision !== task.revision || res.destroyed) return task;
    if (entry.waiters.size >= 12) throw fail(429, '正在核对这条消息，请稍后再试。');
    return new Promise((resolve) => {
      function release() {
        entry.waiters.delete(release);
        res.off('close', release);
        clearTimeout(timer);
        resolve(entry.task);
      }
      const timer = setTimeout(release, 10000);
      timer.unref();
      res.once('close', release);
      entry.waiters.add(release);
    });
  }
  function publish(entry, task) {
    entry.task = task;
    for (const release of entry.waiters) release();
    return task;
  }
  function writeSnapshot(entry, changes) {
    const task = { ...entry.task, ...changes, revision: entry.task.revision + 1 };
    save(entry.key, seqKey(task.seq), task);
    return task;
  }
  function store(entry, changes) {
    return publish(entry, writeSnapshot(entry, changes));
  }
  function finish(entry, status, patch = {}) {
    const { key, task, user } = entry;
    if (!live.has(key + ':' + task.id)) return entry.task;
    const lane = lanes.get(key);
    const result = atomic(() => {
      const updated = writeSnapshot(entry, { status, finishedAt: at(), phase: '', ...patch });
      if (lane.length === 1) {
        const value = room(user, task.conversationId);
        if (value.lease?.id === lane.leaseId) {
          delete value.lease;
          save(roomSpace(user), value.id, value);
        }
      }
      return updated;
    });
    publish(entry, result);
    live.delete(key + ':' + task.id);
    const first = lane[0] === entry;
    lane.splice(lane.indexOf(entry), 1);
    if (!lane.length) lanes.delete(key);
    else if (first && !closed) start(lane[0]);
    clearTimeout(entry.timer);
    if (status !== 'done') entry.controller.abort();
    return result;
  }
  function start(entry) {
    setImmediate(() => {
      if (closed || entry.controller.signal.aborted) return;
      void execute(entry).catch(() => {
        if (!closed && pending(entry.task))
          finish(entry, 'error', { error: '回复中断，请稍后重新提问。' });
      });
    });
  }
  async function execute(entry) {
    const {
      user,
      controller: { signal },
    } = entry;
    const task = store(entry, { status: 'running', startedAt: at(), phase: '整理上下文' });
    const previous = history(user, task.conversationId, task.seq);
    if (task.local) {
      finish(entry, 'done', localAnswer(task.local, previous));
      return;
    }
    let prepared;
    try {
      prepared = await chatPrompt(task, previous, files, fileOwner(user), signal);
    } catch {
      if (!signal.aborted)
        finish(entry, 'error', {
          error: '未能完整读取附件，未向模型发送本次提问。请核对文件后重试。',
        });
      return;
    }
    if (signal.aborted) return;
    store(entry, { phase: '等待回复', sources: prepared.sources });
    const output = await complete(prepared.messages, {
      owner: user,
      source: 'personal-agent/chat',
      thinkingLevel: task.thinkingLevel,
      signal,
      queue: true,
      timeout: 90000,
      maxTokens: 4000,
      onDelta: (text) => {
        if (signal.aborted || !pending(entry.task)) return;
        publish(entry, {
          ...entry.task,
          phase: '回复中',
          output: entry.task.output + text,
          revision: entry.task.revision + 1,
        });
      },
    });
    if (signal.aborted) return;
    if (!output?.trim() || output.length > 32000) throw Error();
    finish(entry, 'done', { output });
  }
  function accept(user, input) {
    const key = roomKey(user, input.conversationId);
    const lane = lanes.get(key) ?? [];
    const result = atomic(() => {
      const existing = lookup(user, input.id);
      if (existing) {
        if (
          existing.conversationId !== input.conversationId ||
          existing.input !== input.input ||
          existing.thinkingLevel !== input.thinkingLevel ||
          JSON.stringify(existing.attachments) !== JSON.stringify(input.attachments)
        )
          throw fail(409, '消息编号已用于其他内容，请核对原消息。');
        return { existing };
      }
      const value = room(user, input.conversationId);
      const local = localRequest(input);
      if (!local && !complete) throw fail(503, '星屿对话模型尚未配置，本次没有发送。');
      if (
        closed ||
        live.size >= 32 ||
        [...live.values()].filter((row) => row.user === user).length >= 8
      )
        throw fail(429, '排队的消息较多，请稍后重试。');
      if (value.lease && value.lease.id !== lane.leaseId && value.lease.until > now())
        throw fail(409, '对话正在其他进程中处理，请先核对消息状态。');
      const attachmentFiles = files
        .selected(fileOwner(user), value.id, input.attachments)
        .map(viewFile);
      const seq = ++value.count;
      const task = {
        ...input,
        seq,
        backend: 'pa',
        attachmentFiles,
        local,
        status: 'queued',
        createdAt: at(),
        revision: 1,
        access: 'read',
        projectId: null,
        parentId: null,
        mode: 'queue',
        thinking: '',
        tools: [],
        phase: '排队中',
        compacting: false,
        output: '',
        expiresAt: now() + 150000,
      };
      put(receipts(user), input.id, { seq, conversationId: value.id });
      put(key, seqKey(seq), task);
      if (seq === 1)
        value.title = (input.input.trim().replace(/\s+/g, ' ') || attachmentFiles[0].name).slice(
          0,
          70,
        );
      value.updatedAt = task.createdAt;
      value.lease = { id: lane.leaseId ?? input.id, until: task.expiresAt };
      save(roomSpace(user), value.id, value);
      return { task };
    });
    if (result.existing) return [200, { task: result.existing }];
    const entry = {
      task: result.task,
      user,
      key,
      controller: new AbortController(),
      waiters: new Set(),
    };
    entry.timer = setTimeout(
      () => finish(entry, 'interrupted', { phase: '等待超时，未自动重试。' }),
      150000,
    );
    entry.timer.unref();
    live.set(key + ':' + input.id, entry);
    lane.leaseId ??= input.id;
    lane.push(entry);
    lanes.set(key, lane);
    if (lane.length === 1) start(entry);
    return [202, { task: entry.task }];
  }
  function stop(user, task) {
    if (!pending(task)) return task;
    const entry = live.get(roomKey(user, task.conversationId) + ':' + task.id);
    if (!entry) throw fail(409, '暂时无法确认停止结果，请重新核对。');
    return finish(entry, 'cancelled');
  }
  async function handle(req, url, res, json, actor, body) {
    if (!url.pathname.startsWith(base)) return false;
    const m = /^(conversations|messages)(?:\/([^/]+)(?:\/(files)(?:\/([^/]+))?)?)?$/.exec(
      url.pathname.slice(base.length),
    );
    if (!m) return false;
    if (!actor) throw fail(401, '请先登录账号。');
    const user = actor.id;
    const { method } = req;
    const id = m[2] ? uuid.parse(m[2]) : null;
    const [, , , isFile, fileId] = m;
    if (m[1] === 'messages' && !isFile) {
      if (!id && method === 'POST') {
        json(...accept(user, message.parse(await body(req, { maxBytes: 80000 }))));
      } else if (id && (method === 'GET' || method === 'DELETE')) {
        const task = lookup(user, id);
        if (!task) throw missing();
        const next =
          method === 'DELETE'
            ? stop(user, task)
            : await watch(user, task, url.searchParams.get('after'), res);
        if (!res.destroyed) json(200, { task: next });
      } else throw missing();
    } else if (m[1] === 'conversations') {
      if (isFile) {
        room(user, id);
        const owner = fileOwner(user);
        if (method === 'GET' && fileId) await files.download(owner, id, uuid.parse(fileId), res);
        else if (method === 'POST' && !fileId) {
          const name = z.string().min(1).max(160).parse(url.searchParams.get('name'));
          if (uploads.has(owner)) throw fail(429, '请等待上一个文件上传完成。');
          uploads.add(owner);
          try {
            const items = files.list(owner, id);
            const remaining = 200 * 1024 * 1024 - items.reduce((sum, item) => sum + item.bytes, 0);
            if (items.length >= 100 || remaining <= 0) throw fail(409, '当前对话的附件已达上限。');
            const bytes = await readUpload(req);
            if (bytes.length > remaining) throw fail(409, '加入该附件会超出对话容量。');
            json(201, { file: viewFile(await files.save(owner, id, name, bytes)) });
          } finally {
            uploads.delete(owner);
          }
        } else throw missing();
      } else if (!id && method === 'GET') {
        json(200, {
          conversations: list.all(roomSpace(user)).map((row) => presentRoom(JSON.parse(row.data))),
          configured: !!complete,
        });
      } else if (!id && method === 'POST') {
        json(...createRoom(user, create.parse(await body(req, { maxBytes: 1024 }))));
      } else if (id && method === 'GET') {
        const conversation = room(user, id);
        const before = z.coerce
          .number()
          .int()
          .positive()
          .max(conversation.count + 1)
          .parse(url.searchParams.get('before') ?? conversation.count + 1);
        json(200, { conversation: presentRoom(conversation), tasks: history(user, id, before) });
      } else throw missing();
    } else throw missing();
    return true;
  }
  function close() {
    closed = true;
    for (const entry of live.values())
      finish(entry, 'interrupted', { phase: '服务重启，未自动重试。' });
  }
  return { handle, close };
}

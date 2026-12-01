import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { createDshAppTools } from './dsh-app-tools.mjs';
import { personalAppTools } from './personal-app-tools.mjs';
import { applyDshFrame, emptyDshSession, dshSessionView } from '../shared/dsh-session.mjs';
const live = new Set(['queued', 'running', 'waiting_user']);
const stable = (value) => {
  const h = createHash('sha256').update(value).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const guidance =
  'DPH 尚未关联当前账号。请管理员配置 SUPERAGENT_LOCAL_DPH_CONFIG（专用工作区与0600配置文件），并保持 DPH 在线；也可显式选择 Pi（兼容）。';
function measuredUsage(records) {
  const usage = {};
  const counts = new Set();
  for (const record of records) {
    const event = record.event;
    if (!event) continue;
    if (event.type === 'turn/start') counts.add(event.data?.turn);
    const source = event.data?.usage || event.data?.message?.usage;
    if (source)
      for (const [name, aliases] of Object.entries({
        inputTokens: ['inputTokens', 'input', 'prompt_tokens'],
        outputTokens: ['outputTokens', 'output', 'completion_tokens'],
        cacheReadTokens: ['cacheReadTokens', 'cacheRead', 'prompt_cache_hit_tokens'],
        cost: ['cost', 'totalCost'],
      })) {
        const value = aliases
          .map((k) => source[k])
          .find((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
        if (value !== undefined) usage[name] = (usage[name] || 0) + value;
      }
  }
  if (counts.size) usage.turns = counts.size;
  return usage;
}
export function createSuperAgentDph(
  db,
  {
    ledger,
    transport,
    body,
    engine,
    sessionActive,
    actorFor,
    endpoint = '',
    now = Date.now,
    start = true,
    intervalMs = 1500,
  },
) {
  const boot = randomUUID();
  let closed = false,
    reachable = false,
    lastError = guidance;
  const admissions = new Map(),
    starting = new Set(),
    syncing = new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS superagent_dph_tasks(owner TEXT NOT NULL,task_id TEXT NOT NULL,session_id TEXT NOT NULL,
    prompt_id TEXT NOT NULL,state TEXT NOT NULL,run_id TEXT,boot_id TEXT NOT NULL,snapshot TEXT NOT NULL DEFAULT '{}',usage TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,PRIMARY KEY(owner,task_id),UNIQUE(owner,session_id));`);
  const binding = (owner, id) =>
    db.prepare('SELECT * FROM superagent_dph_tasks WHERE owner=? AND task_id=?').get(owner, id);
  const runFor = (owner, id) =>
    db.prepare('SELECT * FROM personal_schedule_runs WHERE owner=? AND task_id=?').get(owner, id);
  const targetActive = (owner, conversation, _connection, session) => {
    const row = binding(owner, conversation);
    return (
      !!row &&
      row.session_id === session &&
      live.has(ledger.get(owner, conversation)?.status) &&
      !closed
    );
  };
  const software = createDshAppTools(db, {
    body,
    endpoint,
    engine,
    sessionActive,
    now,
    targetActive,
    backgroundActive: (r) => {
      const row = binding(r.owner, r.conversation_id);
      const run = row && runFor(r.owner, row.task_id);
      return (
        !!row &&
        row.prompt_id === r.id &&
        row.session_id === r.session_id &&
        run?.id === r.run_id &&
        ['dispatching', 'queued', 'running', 'waiting_user'].includes(run.status) &&
        !!actorFor(r.owner) &&
        targetActive(r.owner, row.task_id, null, row.session_id)
      );
    },
  });
  function status(owner) {
    return {
      configured: !!transport && transport.ownerId === owner,
      available: !!transport && transport.ownerId === owner && reachable,
      guide: reachable ? '' : lastError || guidance,
      projectId: transport?.ownerId === owner ? transport.target.projectId : null,
      projectName: transport?.ownerId === owner ? transport.target.projectName : null,
    };
  }
  async function available(owner) {
    if (!transport || transport.ownerId !== owner || !software.enabled) throw fail(503, guidance);
    try {
      await transport.available();
      reachable = true;
      lastError = '';
      return true;
    } catch {
      reachable = false;
      lastError =
        'DPH 控制通道或专用工作区不可用，请检查0600配置、DPH在线状态与工作区绑定。Pi 仅在显式选择后使用。';
      throw fail(503, lastError);
    }
  }
  function change(owner, id, status, fields = {}) {
    let task = ledger.get(owner, id);
    if (!live.has(task?.status)) return task;
    if (
      ['queued', 'waiting_user'].includes(task.status) &&
      ['succeeded', 'failed'].includes(status)
    )
      task = ledger.report(owner, id, {
        status: 'running',
        revision: task.revision,
        attention: '',
      });
    if (
      task.status === status &&
      Object.entries(fields).every(([key, value]) => task[key] === value)
    )
      return task;
    return ledger.report(owner, id, { ...fields, status, revision: task.revision });
  }
  async function admit(actor, input) {
    const old = binding(actor.id, input.id);
    if (old) return;
    await available(actor.id);
    if (input.projectId != null && input.projectId !== transport.target.projectId)
      throw fail(404, '请选择已配置的 DPH 专用工作区。');
    const run = runFor(actor.id, input.id);
    if (!run && !actor.sessionHash) throw fail(403, '即时DPH委派需要当前登录会话。');
    admissions.set(actor.id + ':' + input.id, {
      sessionHash: actor.sessionHash,
      runId: run?.id ?? null,
    });
  }
  async function startTask({ owner, task }) {
    const key = owner + ':' + task.id;
    if (binding(owner, task.id)) {
      await sync(owner, task.id, true);
      return ledger.get(owner, task.id);
    }
    const authority = admissions.get(key);
    if (!authority) throw fail(403, 'DPH委派缺少本次签发权限，未发送。');
    admissions.delete(key);
    const sessionId = stable('personal-dph-session:' + owner + ':' + task.id),
      promptId = stable('personal-dph-prompt:' + owner + ':' + task.id);
    db.prepare(
      'INSERT INTO superagent_dph_tasks(owner,task_id,session_id,prompt_id,state,run_id,boot_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
    ).run(owner, task.id, sessionId, promptId, 'creating', authority.runId, boot, now());
    starting.add(key);
    try {
      await available(owner);
      await transport.create({ sessionId, title: task.title, endpoint });
      if (closed) return;
      const row = binding(owner, task.id);
      const conversation = {
        id: task.id,
        connection_id: transport.target.connectionId,
        session_id: sessionId,
      };
      const request = { id: promptId, text: task.input, attachments: [] };
      if (!live.has(ledger.get(owner, task.id)?.status)) return;
      const chat = { bindAppTools: (id, payload) => transport.bindAppTools(id, payload) };
      if (authority.runId)
        await software.prepareBackground({
          owner,
          conversation,
          request,
          chat,
          runId: authority.runId,
          expiresAt: now() + 5 * 60000,
        });
      else
        await software.prepare(
          { id: owner, sessionHash: authority.sessionHash },
          conversation,
          request,
          chat,
          { allowlist: personalAppTools },
        );
      if (closed || !live.has(ledger.get(owner, task.id)?.status)) {
        software.revokeTask(owner, promptId);
        return;
      }
      db.prepare(
        "UPDATE superagent_dph_tasks SET state='dispatching' WHERE owner=? AND task_id=?",
      ).run(owner, task.id);
      const receipt = await transport.prompt({ sessionId, promptId, text: task.input });
      if (closed) return;
      if (receipt.accepted !== true) throw Error('DPH未确认接受本次委派。');
      db.prepare(
        "UPDATE superagent_dph_tasks SET state='accepted' WHERE owner=? AND task_id=?",
      ).run(owner, task.id);
      change(owner, task.id, 'running', { attention: '' });
    } catch {
      if (!closed) {
        software.revokeTask(owner, promptId);
        change(owner, task.id, 'unknown', {
          attention: '',
          report: 'DPH 连接或投递中断，结果待核对，系统不会自动重放。',
        });
      }
    } finally {
      starting.delete(key);
    }
    if (!closed) await sync(owner, task.id);
    return !closed ? ledger.get(owner, task.id) : undefined;
  }
  async function sync(owner, id, recover = false) {
    const key = owner + ':' + id;
    if (closed || starting.has(key)) return;
    if (syncing.has(key)) return syncing.get(key);
    const row = binding(owner, id);
    if (!row || !live.has(ledger.get(owner, id)?.status)) return;
    const promise = (async () => {
      try {
        const grant = software.task({ owner, task: row.prompt_id });
        if (
          row.boot_id === boot &&
          row.state === 'accepted' &&
          grant &&
          !software.active({ owner, task: row.prompt_id, conversation: id })
        ) {
          await stop({ owner, task: ledger.get(owner, id) });
          return;
        }
        const raw = await transport.read(row.session_id);
        if (closed) return;
        if (raw.sessionId !== row.session_id || !Array.isArray(raw.records))
          throw Error('DPH执行记录不匹配。');
        const state = applyDshFrame(
          emptyDshSession(),
          {
            type: 'snapshot',
            header: { id: row.session_id },
            records: raw.records,
            cursor: raw.records.at(-1)?.event?.seq ?? -1,
          },
          row.session_id,
        );
        const view = dshSessionView(state);
        const usage = measuredUsage(raw.records);
        const waiting = raw.interactions?.length || raw.passive?.pendingInput?.length;
        const snapshot = {
          ...view,
          interactions: (raw.interactions ?? []).map((q) => ({
            id: String(q.id).slice(0, 200),
            question: String(q.question ?? '请在DPH原会话回复').slice(0, 2000),
          })),
          usage,
        };
        db.prepare(
          'UPDATE superagent_dph_tasks SET snapshot=?,usage=? WHERE owner=? AND task_id=?',
        ).run(JSON.stringify(snapshot), JSON.stringify(usage), owner, id);
        software.observe(owner, id, state);
        const human = state.events.find(
          (e) => e.type === 'user/message' && e.data.source?.rpcId === row.prompt_id,
        );
        const turn =
          human?.data.turn ??
          (human &&
            state.events.findLast((e) => e.type === 'turn/start' && e.seq < human.seq)?.data.turn);
        const ended =
          human &&
          state.events.find(
            (e) => e.type === 'turn/end' && e.seq > human.seq && e.data.turn === turn,
          );
        const originalMessages = ended
          ? view.messages.filter(
              (m) => m.role === 'assistant' && Number(m.id) > human.seq && Number(m.id) < ended.seq,
            )
          : view.messages.filter((m) => m.role === 'assistant');
        if (ended) {
          const kind = ended.data.reason.kind;
          change(
            owner,
            id,
            kind === 'completed' ? 'succeeded' : kind === 'aborted' ? 'cancelled' : 'failed',
            {
              attention: '',
              report:
                originalMessages
                  .map((m) => m.text)
                  .join('\n')
                  .slice(-12000) ||
                ended.data.reason.error ||
                'DPH执行已结束。',
              ...(kind === 'completed' ? { progress: 100 } : {}),
            },
          );
          software.revokeTask(owner, row.prompt_id, 'ended');
        } else if (recover || row.boot_id !== boot) {
          software.revokeTask(owner, row.prompt_id);
          change(owner, id, 'unknown', {
            attention: '',
            report: '服务曾中断，原DPH执行尚未确认完成。仅核对原会话，不重放。',
          });
        } else if (waiting)
          change(owner, id, 'waiting_user', {
            attention:
              snapshot.interactions[0]?.question ||
              'DPH正在等待你的回复，请打开本次执行记录或DPH原会话。',
          });
        else change(owner, id, 'running', { attention: '' });
      } catch {
        if (!closed) {
          reachable = false;
          lastError = guidance;
          software.revokeTask(owner, row.prompt_id);
          change(owner, id, 'unknown', {
            attention: '',
            report: 'DPH连接中断或记录不可读，请核对原执行对话；任务不会自动重放。',
          });
        }
      }
    })().finally(() => syncing.delete(key));
    syncing.set(key, promise);
    return promise;
  }
  async function refresh(owner) {
    if (closed) return;
    const rows = db
      .prepare(
        "SELECT b.owner,b.task_id FROM superagent_dph_tasks b JOIN superagent_tasks t ON t.owner=b.owner AND t.id=b.task_id WHERE t.status IN ('queued','running','waiting_user')" +
          (owner ? ' AND b.owner=?' : ''),
      )
      .all(...(owner ? [owner] : []));
    await Promise.all(rows.map((r) => sync(r.owner, r.task_id)));
  }
  async function stop({ owner, task }) {
    const row = binding(owner, task.id);
    if (!row) throw fail(404, 'DPH执行不存在。');
    software.revokeTask(owner, row.prompt_id);
    try {
      const receipt = await transport.cancel(row.session_id);
      if (receipt.accepted !== true) throw Error();
      if (!closed)
        change(owner, task.id, 'cancelled', { attention: '', report: '已停止本次DPH执行。' });
    } catch {
      if (!closed)
        change(owner, task.id, 'unknown', {
          attention: '',
          report: 'DPH停止结果尚未确认，请核对原会话，不会重放。',
        });
      throw fail(502, 'DPH停止回执待核对。');
    }
  }
  function describe(owner, id) {
    const row = binding(owner, id);
    return row
      ? {
          origin: 'dph',
          conversationId: id,
          nativeSessionId: row.session_id,
          usage: JSON.parse(row.usage),
          readonly: true,
        }
      : {};
  }
  const timer = start ? setInterval(() => void refresh().catch(() => {}), intervalMs) : null;
  timer?.unref();
  if (transport) void available(transport.ownerId).catch(() => {});
  return {
    admit,
    start: startTask,
    stop,
    status,
    refresh,
    describe,
    owns: (owner, id) => !!binding(owner, id),
    appActive: (ctx) => software.active(ctx),
    before: (req, ...args) => (software.accepts(req) ? software.before(req, ...args) : false),
    async handle(req, url, json, actor, body) {
      const match = url.pathname.match(
        /^\/api\/superagent\/dph\/tasks\/([a-f0-9-]+)(?:\/(open))?$/,
      );
      if (!match) return false;
      if (!actor?.id) throw fail(401, '请先登录。');
      const id = z.string().uuid().parse(match[1]);
      const row = binding(actor.id, id);
      if (!row) throw fail(404, 'DPH执行不存在。');
      if (req.method === 'GET' && !match[2]) {
        await sync(actor.id, id);
        json(200, {
          task: { ...ledger.get(actor.id, id), ...describe(actor.id, id) },
          execution: {
            ...JSON.parse(binding(actor.id, id).snapshot),
            sessionId: row.session_id,
            readonly: true,
            source: 'DPH专用会话',
          },
        });
      } else if (req.method === 'POST' && match[2] === 'open') {
        z.object({})
          .strict()
          .parse(await body(req, { maxBytes: 100 }));
        await transport.open(row.session_id);
        json(200, { ok: true });
      } else throw fail(405, '不支持的DPH操作。');
      return true;
    },
    close() {
      closed = true;
      clearInterval(timer);
      software.close();
      admissions.clear();
    },
  };
}

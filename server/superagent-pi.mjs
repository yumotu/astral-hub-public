import { createHash } from 'node:crypto';
import { fail } from './accounts.mjs';

const active = new Set(['queued', 'running', 'waiting_user']);
const credential = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bbearer\s+[a-z0-9._~+/-]{8,}|\b(?:sk|gh[pousr]|github_pat)[-_][a-z0-9_-]{10,}|(?:密码|授权码|访问令牌|密钥|api[_ -]?key|authorization|access[_ -]?token|password)\s*[:：=]\s*\S+/iu;

function memoryText(value, limit) {
  return credential.test(value) ? '' : value.slice(0, limit);
}

function childId(owner, id) {
  const hex = createHash('sha256').update(`superagent:pi:${owner}:${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function childStatus(task) {
  if (!task || task.status === 'interrupted') return 'unknown';
  if (task.status === 'done') return 'succeeded';
  if (task.status === 'error') return 'failed';
  if (task.status === 'cancelled') return 'cancelled';
  if (task.status === 'queued') return 'queued';
  const waiting = task.uiRequests?.some((request) => request.status === 'pending');
  return task.status === 'running' && waiting ? 'waiting_user' : 'running';
}

export function createSuperAgentPi(db, { ledger, tasks, storedOutput, knownRequest, saveConversation }) {
  db.exec(`CREATE TABLE IF NOT EXISTS superagent_pi_tasks (
    owner TEXT NOT NULL,
    task_id TEXT NOT NULL,
    pi_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    PRIMARY KEY(owner,task_id),
    UNIQUE(owner,pi_id),
    FOREIGN KEY(owner,task_id) REFERENCES superagent_tasks(owner,id) ON DELETE CASCADE
  )`);
  const byTask = db.prepare('SELECT * FROM superagent_pi_tasks WHERE owner=? AND task_id=?');
  const byChild = db.prepare('SELECT task_id FROM superagent_pi_tasks WHERE owner=? AND pi_id=?');
  const insert = db.prepare('INSERT INTO superagent_pi_tasks(owner,task_id,pi_id,signature) VALUES(?,?,?,?)');
  const priorTurns = db.prepare(`SELECT prior.input,prior.report FROM superagent_tasks prior
    JOIN superagent_tasks current ON current.owner=prior.owner AND current.project_id IS prior.project_id
    JOIN superagent_pi_tasks binding ON binding.owner=prior.owner AND binding.task_id=prior.id
    WHERE current.owner=? AND current.id=? AND prior.status='succeeded' AND prior.rowid<current.rowid
    ORDER BY prior.rowid DESC LIMIT 4`);

  function sync(owner, id, task) {
    let current = ledger.get(owner, id);
    if (!current || !active.has(current.status)) return current;
    const status = childStatus(task);
    if (status === 'queued') return current; // Pi can briefly retry scheduling after a capacity response.
    if (
      (current.status === 'queued' && ['waiting_user', 'succeeded', 'failed'].includes(status)) ||
      (current.status === 'waiting_user' && ['succeeded', 'failed'].includes(status))
    ) {
      current = ledger.report(owner, id, { status: 'running', revision: current.revision, attention: '' });
    }
    const pending = status === 'waiting_user'
      ? task.uiRequests.find((request) => request.status === 'pending')
      : null;
    const attention = pending
      ? ([pending.title, pending.message].find((entry) => typeof entry === 'string' && entry) ||
          '请打开执行对话回复 subagent。').slice(0, 12000)
      : '';
    if (current.status === status && current.attention === attention) return current;
    const report = status === 'succeeded'
      ? (task.output || storedOutput(owner, task.id) || '').slice(0, 12000)
      : status === 'failed' || status === 'unknown'
        ? (task?.error || '没有查到已确认的 Pi 执行结果，请检查执行对话。').slice(0, 12000)
        : undefined;
    return ledger.report(owner, id, {
      status,
      revision: current.revision,
      attention,
      ...(report !== undefined ? { report } : {}),
      ...(status === 'succeeded' ? { progress: 100 } : {}),
    });
  }

  function create(owner, input, prepare) {
    const { attachments, ...request } = input;
    const next = { ...request, conversationId: request.id, projectId: request.projectId ?? null };
    if (request.conversationId != null && request.conversationId !== request.id)
      throw fail(400, 'Pi 委派使用任务专属对话。');
    const signature = JSON.stringify([next.projectId, attachments]);
    const known = byTask.get(owner, next.id);
    if (known) {
      if (known.signature !== signature) throw fail(409, '委派任务编号已存在其他项目或附件。');
      ledger.create(owner, next);
      return sync(owner, next.id, tasks.get(owner, known.pi_id));
    }
    const id = childId(owner, next.id);
    if (ledger.get(owner, next.id) || tasks.get(owner, id) || knownRequest(owner, id))
      throw fail(409, '委派编号已有历史记录，请另建任务。');
    const payload = prepare(next, id, attachments);
    db.exec('SAVEPOINT superagent_pi_submission');
    try {
      const record = ledger.create(owner, next);
      insert.run(owner, next.id, id, signature);
      saveConversation(owner, next);
      tasks.add(owner, payload);
      db.exec('RELEASE superagent_pi_submission');
      return record;
    } catch (error) {
      db.exec('ROLLBACK TO superagent_pi_submission; RELEASE superagent_pi_submission');
      throw error;
    }
  }

  function syncExisting() {
    const records = db.prepare(`SELECT b.owner,b.task_id,b.pi_id FROM superagent_pi_tasks b
      JOIN superagent_tasks t ON t.owner=b.owner AND t.id=b.task_id
      WHERE t.status IN ('queued','running','waiting_user')`).all();
    for (const record of records) sync(record.owner, record.task_id, tasks.get(record.owner, record.pi_id));
  }

  function onEvent(owner, task, event) {
    if (!task.subagent || !['task', 'extension_ui_request', 'extension_ui_resolved'].includes(event.type)) return;
    const record = byChild.get(owner, task.id);
    if (record) sync(owner, record.task_id, task);
  }

  async function stop(owner, id, revision) {
    const record = byTask.get(owner, id);
    const current = ledger.get(owner, id);
    if (current.revision !== revision) throw fail(409, '委派任务已更新，请重新读取。');
    if (!active.has(current.status)) return current;
    const task = tasks.get(owner, record.pi_id);
    if (!task || !['queued', 'running', 'stopping'].includes(task.status)) return sync(owner, id, task);
    const stopped = task.status === 'stopping' ? task : await tasks.stop(owner, task.id);
    return sync(owner, id, stopped);
  }

  return {
    create,
    owns: (owner, id) => !!byTask.get(owner, id),
    history: (owner, id) => priorTurns.all(owner, id).reverse().flatMap(({ input, report }) => {
      const request = memoryText(input, 600);
      const summary = memoryText(report, 1000);
      return request && summary
        ? [{ role: 'user', content: request }, { role: 'assistant', content: summary }]
        : [];
    }),
    onEvent,
    syncExisting,
    stop,
  };
}

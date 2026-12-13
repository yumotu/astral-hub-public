import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { createComputerContinuationLinks } from './work-computer-continuations.mjs';
import { createProjectLabels } from './project-labels.mjs';
import { parseComputerAuthorization } from '../shared/computer-authorization.mjs';

const uuid = z.string().uuid();
const active = new Set(['queued', 'running', 'waiting_user']);
const taskSchema = z
  .object({
    id: uuid,
    deviceId: uuid,
    projectId: uuid,
    title: z.string().trim().min(1).max(200),
    input: z.string().trim().min(1).max(8000),
    access: z.enum(['read', 'edit']).default('read'),
    execute: z.boolean().default(false),
    reason: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine(
    (value) => !value.execute || value.access === 'edit',
    '命令执行需选择可修改文件的任务模式。',
  );
const replySchema = z
  .object({
    id: uuid,
    taskId: uuid,
    revision: z.number().int().positive(),
    text: z.string().trim().min(1).max(120),
  })
  .strict();
const jobIdFor = (owner, task) => {
  const hex = createHash('sha256').update(`superagent:computer:${owner}:${task}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export function createSuperAgentComputer(db, { ledger, relay, actorFor, now = Date.now, onBackgroundGrant = () => {} }) {
  db.exec(`CREATE TABLE IF NOT EXISTS superagent_computer_tasks(
    owner TEXT NOT NULL,task_id TEXT NOT NULL,device_id TEXT NOT NULL,project_id TEXT NOT NULL,
    access TEXT NOT NULL,execute INTEGER NOT NULL,job_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,
    grant_id TEXT,signature TEXT NOT NULL,PRIMARY KEY(owner,task_id),
    FOREIGN KEY(owner,task_id) REFERENCES superagent_tasks(owner,id));
  CREATE TABLE IF NOT EXISTS superagent_computer_grants(
    owner TEXT NOT NULL,id TEXT NOT NULL,device_id TEXT NOT NULL,project_id TEXT NOT NULL,
    access TEXT NOT NULL,execute INTEGER NOT NULL,task_id TEXT,expires_at INTEGER,revoked_at INTEGER,
    created_at INTEGER NOT NULL,PRIMARY KEY(owner,id));
  CREATE INDEX IF NOT EXISTS superagent_computer_grants_target ON superagent_computer_grants(owner,device_id,project_id);
  CREATE TABLE IF NOT EXISTS superagent_computer_decisions(
    owner TEXT NOT NULL,id TEXT NOT NULL,signature TEXT NOT NULL,task_id TEXT NOT NULL,PRIMARY KEY(owner,id));`);
  for (const table of ['superagent_computer_tasks', 'superagent_computer_grants']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'plan_id'))
      db.exec(`ALTER TABLE ${table} ADD COLUMN plan_id TEXT`);
  }
  const labels = createProjectLabels(db);
  const byTask = db.prepare('SELECT * FROM superagent_computer_tasks WHERE owner=? AND task_id=?');
  const byJob = db.prepare('SELECT * FROM superagent_computer_tasks WHERE job_id=?');
  const jobFor = db.prepare('SELECT * FROM relay_jobs WHERE owner=? AND id=?');
  const grantFor = db.prepare('SELECT * FROM superagent_computer_grants WHERE owner=? AND id=?');
  const continuation = createComputerContinuationLinks(db);
  const withInput = (binding) => ({
    ...binding, task_input: ledger.get(binding.owner, binding.task_id)?.input,
  });
  const latestJob = (binding) => continuation(withInput(binding));
  function bindingForJob(job) {
    const root = byJob.get(job.id);
    if (root) return root;
    if (!job.resumed) return null;
    const binding = byTask.get(job.owner, job.conversation_id);
    return binding && continuation(withInput(binding), job.id) ? binding : null;
  }
  const inflight = new Map();

  function targets(owner) {
    return db
      .prepare(
        `SELECT p.*,d.name AS device_name,d.last_seen,d.id AS device FROM relay_projects p
      JOIN relay_devices d ON d.id=p.device_id WHERE d.owner=? AND d.revoked=0 AND d.expires>?
      AND p.revoked=0 ORDER BY d.name,p.name`,
      )
      .all(owner, now())
      .map((row) => ({
        deviceId: row.device,
        projectId: row.id,
        deviceName: row.device_name,
        projectName: labels.decorate(owner, row.device, [{ id: row.id, name: row.name }])[0].name,
        online: now() - row.last_seen < 45000,
        allowWrite: Boolean(row.allow_write),
        allowExecute: Boolean(row.allow_execute),
        allowBackground: JSON.parse(row.permissions || '[]').includes('computer.background'),
      }));
  }
  function target(owner, binding) {
    const found = targets(owner).find(
      (item) => item.deviceId === binding.device_id && item.projectId === binding.project_id,
    );
    if (!found) throw fail(403, '目标电脑或项目授权已撤销。');
    if (binding.plan_id && !found.allowBackground)
      throw fail(403, '请在电脑本机开启该项目的后台任务权限，再授权本期运行。');
    if (binding.access === 'edit' && !found.allowWrite)
      throw fail(403, '目标电脑尚未开放文件修改权限，请在电脑端更新该项目权限。');
    if (binding.execute && !found.allowExecute)
      throw fail(403, '目标电脑尚未开放命令执行权限，请在电脑端更新该项目权限。');
    return found;
  }
  function validGrant(binding, grant) {
    return (
      grant &&
      grant.revoked_at === null &&
      (grant.expires_at === null || grant.expires_at > now()) &&
      grant.device_id === binding.device_id &&
      grant.project_id === binding.project_id &&
      (grant.plan_id ?? null) === (binding.plan_id ?? null) &&
      (!grant.task_id || grant.task_id === binding.task_id) &&
      (binding.access === 'read' || grant.access === 'edit') &&
      (!binding.execute || grant.execute)
    );
  }
  function reusableGrant(binding) {
    return db
      .prepare(
        `SELECT * FROM superagent_computer_grants WHERE owner=? AND device_id=? AND project_id=?
      AND task_id IS NULL AND plan_id IS NULL AND revoked_at IS NULL ORDER BY created_at DESC`,
      )
      .all(binding.owner, binding.device_id, binding.project_id)
      .find((grant) => validGrant(binding, grant));
  }
  function scopeFor(job) {
    const binding = bindingForJob(job);
    if (!binding) return null;
    if (!binding.grant_id) return { grantId: null, expiresAt: null, scope: 'read', revoked: false, active: false, expired: false, backgroundPlanId: binding.plan_id };
    const grant = grantFor.get(binding.owner, binding.grant_id);
    if (!grant) return null;
    return {
      grantId: binding.grant_id,
      backgroundPlanId: grant.plan_id,
      expiresAt: grant.expires_at === null ? null : new Date(grant.expires_at).toISOString(),
      scope: grant.task_id ? 'once' : grant.expires_at === null ? 'persistent' : 'timed',
      revoked: grant.revoked_at !== null,
      expired: grant.expires_at !== null && grant.expires_at <= now(),
      active: !!validGrant(binding, grant) && (!grant.task_id || active.has(ledger.get(binding.owner, binding.task_id)?.status)),
    };
  }
  function allowedJob(job) {
    const binding = bindingForJob(job);
    if (!binding) return;
    target(binding.owner, binding);
    if (
      (binding.access === 'edit' || binding.execute) &&
      !validGrant(binding, grantFor.get(binding.owner, binding.grant_id))
    )
      throw fail(403, '此电脑任务的授权已到期或撤销。');
  }
  function report(owner, id, status, fields = {}) {
    let current = ledger.get(owner, id);
    if (!active.has(current?.status)) return current;
    if (
      ['queued', 'waiting_user'].includes(current.status) &&
      ['succeeded', 'failed'].includes(status)
    )
      current = ledger.report(owner, id, { status: 'running', revision: current.revision });
    if (
      current.status === status &&
      Object.entries(fields).every(([key, value]) => current[key] === value)
    )
      return current;
    return ledger.report(owner, id, { ...fields, status, revision: current.revision });
  }
  function sync(binding) {
    const current = ledger.get(binding.owner, binding.task_id);
    if (!active.has(current?.status)) return current;
    const job = latestJob(binding);
    if (!job) {
      if (binding.state === 'dispatching' && !inflight.has(binding.owner + ':' + binding.task_id))
        return report(binding.owner, binding.task_id, 'unknown', {
          attention: '',
          report: '任务提交曾被中断，请核对原执行记录。',
        });
      return current;
    }
    const state = JSON.parse(job.state || '{}');
    if (['queued', 'running'].includes(job.status)) {
      try {
        allowedJob(job);
      } catch {
        // The existing Relay stop protocol terminates the worker and its process tree.
        relay.cancelJob(binding.owner, job.id);
        db.prepare("UPDATE relay_jobs SET error='电脑任务授权已到期或撤销。' WHERE id=?").run(
          job.id,
        );
        return report(binding.owner, binding.task_id, 'cancelled', {
          attention: '',
          report: '电脑任务授权已到期或撤销，已请求停止。',
        });
      }
    }
    const question = state.uiRequests?.find((item) => item.status === 'pending');
    const statuses = {
      queued: 'queued',
      running: question ? 'waiting_user' : 'running',
      done: 'succeeded',
      error: 'failed',
      cancelled: 'cancelled',
      interrupted: 'unknown',
    };
    const status = statuses[job.status] || 'unknown';
    const fields = { attention: question ? question.title || '请打开执行对话回复。' : '' };
    if (status === 'succeeded') Object.assign(fields, { report: job.output, progress: 100 });
    if (['failed', 'unknown', 'cancelled'].includes(status))
      fields.report = job.error || '请核对电脑执行记录。';
    return report(binding.owner, binding.task_id, status, fields);
  }
  function describe(owner, id) {
    const binding = byTask.get(owner, id);
    if (!binding) return {};
    const current = ledger.get(owner, id);
    const job = latestJob(binding);
    return {
      origin: 'computer',
      deviceId: binding.device_id,
      ...(binding.state === 'prepared' && current?.status === 'waiting_user'
        ? {
            authorizationRequest: {
              taskId: id,
              access: binding.access,
              execute: Boolean(binding.execute),
              deviceId: binding.device_id,
              projectId: binding.project_id,
              reason: JSON.parse(binding.signature).reason || (binding.execute ? '任务要求执行命令，命令可能修改项目文件。' : '任务要求修改或生成项目文件。'),
              backgroundPlanId: binding.plan_id,
            },
          }
        : {}),
      authorization: job ? scopeFor(job) : null,
    };
  }
  async function relayRequest(owner, path, input) {
    const req = Readable.from([Buffer.from(JSON.stringify(input))]);
    req.method = 'POST';
    req.headers = {};
    let code, result;
    await relay.after(
      req,
      new URL('http://internal/api/relay' + path),
      (status, value) => {
        code = status;
        result = value;
      },
      actorFor(owner),
    );
    if (!code || code >= 400) throw fail(code || 500, result?.error || '电脑请求未被接受。');
    return result;
  }
  async function dispatch(owner, id) {
    const key = owner + ':' + id;
    if (inflight.has(key)) return inflight.get(key);
    const binding = byTask.get(owner, id);
    if (!binding || binding.state !== 'prepared' || !active.has(ledger.get(owner, id)?.status))
      return;
    const promise = (async () => {
      try {
        target(owner, binding);
        allowedJob({ id: binding.job_id });
        const task = ledger.get(owner, id);
        db.prepare(
          "UPDATE superagent_computer_tasks SET state='dispatching' WHERE owner=? AND task_id=?",
        ).run(owner, id);
        await relayRequest(owner, '/submissions', {
          id: binding.job_id,
          deviceId: binding.device_id,
          projectId: binding.project_id,
          conversationId: id,
          input: task.input,
          access: binding.access,
          execute: Boolean(binding.execute),
          deliveryPreference: 'queue',
        });
        db.prepare(
          "UPDATE superagent_computer_tasks SET state='submitted' WHERE owner=? AND task_id=?",
        ).run(owner, id);
        if (!active.has(ledger.get(owner, id)?.status)) relay.cancelJob(owner, binding.job_id);
      } catch (error) {
        if (!jobFor.get(owner, binding.job_id)) {
          db.prepare(
            "UPDATE superagent_computer_tasks SET state='prepared' WHERE owner=? AND task_id=?",
          ).run(owner, id);
          report(owner, id, 'waiting_user', {
            attention: (error.status
              ? error.message
              : '电脑任务未能提交，请检查连接后重试。'
            ).slice(0, 12000),
          });
          return;
        }
      }
      sync(byTask.get(owner, id));
    })();
    inflight.set(key, promise);
    try {
      await promise;
    } finally {
      inflight.delete(key);
    }
  }
  async function create(owner, input, { planId = null, backgroundGrantId = null } = {}) {
    const data = taskSchema.parse(input);
    const signature = JSON.stringify({ ...data, ...(planId ? { backgroundPlanId: planId } : {}) });
    const known = byTask.get(owner, data.id);
    if (known) {
      if (known.signature !== signature) throw fail(409, '任务编号已用于其他电脑操作。');
      return { ...sync(known), ...describe(owner, data.id) };
    }
    if (ledger.get(owner, data.id)) throw fail(409, '任务编号已用于其他委派。');
    if (db.prepare(
      'SELECT 1 FROM relay_conversations WHERE id=? UNION ALL SELECT 1 FROM relay_closed_conversations WHERE id=? LIMIT 1',
    ).get(data.id, data.id))
      throw fail(409, '此编号已用于电脑历史，请新建独立委派。');
    const binding = {
      owner,
      task_id: data.id,
      device_id: data.deviceId,
      project_id: data.projectId,
      access: data.access,
      execute: Number(data.execute),
      plan_id: planId,
    };
    // Selecting a target establishes ownership, including when that computer is offline.
    if (
      !targets(owner).some(
        (item) => item.deviceId === data.deviceId && item.projectId === data.projectId,
      )
    )
      throw fail(404, '请先配对并选择电脑项目。');
    const background = planId && backgroundGrantId ? grantFor.get(owner, backgroundGrantId) : null;
    const grant = planId ? (validGrant(binding, background) ? background : null) : reusableGrant(binding);
    db.exec('SAVEPOINT superagent_computer_create');
    try {
      ledger.create(owner, {
        id: data.id,
        title: data.title,
        input: data.input,
        runtime: 'Remote',
        conversationId: data.id,
        projectId: data.projectId,
      });
      db.prepare('INSERT INTO superagent_computer_tasks(owner,task_id,device_id,project_id,access,execute,job_id,state,grant_id,signature,plan_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
        owner,
        data.id,
        data.deviceId,
        data.projectId,
        data.access,
        Number(data.execute),
        jobIdFor(owner, data.id),
        'prepared',
        grant?.id ?? null,
        signature,
        planId,
      );
      if ((data.access === 'edit' || data.execute) && !grant) {
        const selected = targets(owner).find(
          (item) => item.deviceId === data.deviceId && item.projectId === data.projectId,
        );
        report(owner, data.id, 'waiting_user', {
          attention: `需要授权 ${selected.deviceName} / ${selected.projectName} 的${data.execute ? '文件修改和命令执行' : '文件修改'}。回复“授权”仅批准本次，或回复“授权两小时”设置时长。`,
        });
      }
      db.exec('RELEASE superagent_computer_create');
    } catch (error) {
      db.exec('ROLLBACK TO superagent_computer_create; RELEASE superagent_computer_create');
      throw error;
    }
    if ((data.access === 'read' && !data.execute) || grant) await dispatch(owner, data.id);
    return { ...ledger.get(owner, data.id), ...describe(owner, data.id) };
  }
  async function authorize(owner, input) {
    const data = replySchema.parse(input);
    const signature = JSON.stringify(data);
    const old = db
      .prepare('SELECT * FROM superagent_computer_decisions WHERE owner=? AND id=?')
      .get(owner, data.id);
    if (old) {
      if (old.signature !== signature) throw fail(409, '授权请求编号已用于其他操作。');
      return { ...ledger.get(owner, data.taskId), ...describe(owner, data.taskId) };
    }
    const binding = byTask.get(owner, data.taskId);
    const task = ledger.get(owner, data.taskId);
    if (!binding || !task) throw fail(404, '电脑委派不存在。');
    if (task.revision !== data.revision) throw fail(409, '电脑任务状态已更新，请重新读取。');
    const decision = parseComputerAuthorization(data.text);
    if (!decision) throw fail(400, '请回复“授权”“授权30分钟”“授权两小时”或“撤销授权”。');
    db.exec('SAVEPOINT superagent_computer_decision');
    try {
      if (decision.action === 'revoke') {
        if (!binding.grant_id) throw fail(409, '此任务没有可撤销的授权。');
        db.prepare('UPDATE superagent_computer_grants SET revoked_at=? WHERE owner=? AND id=?').run(
          now(),
          owner,
          binding.grant_id,
        );
        for (const entry of db
          .prepare('SELECT * FROM superagent_computer_tasks WHERE owner=? AND grant_id=?')
          .all(owner, binding.grant_id))
          sync(entry);
      } else {
        if (binding.state !== 'prepared' || task.status !== 'waiting_user')
          throw fail(409, '当前任务没有等待批准的电脑操作。');
        target(owner, binding);
        const grantId = randomUUID();
        db.prepare('INSERT INTO superagent_computer_grants(owner,id,device_id,project_id,access,execute,task_id,expires_at,revoked_at,created_at,plan_id) VALUES(?,?,?,?,?,?,?,?,NULL,?,?)').run(
          owner,
          grantId,
          binding.device_id,
          binding.project_id,
          binding.access,
          binding.execute,
          decision.scope === 'once' ? binding.task_id : null,
          decision.minutes === null ? null : now() + decision.minutes * 60_000,
          now(),
          binding.plan_id,
        );
        db.prepare(
          'UPDATE superagent_computer_tasks SET grant_id=? WHERE owner=? AND task_id=?',
        ).run(grantId, owner, task.id);
        if (binding.plan_id) onBackgroundGrant(owner, binding.plan_id, grantId);
        report(owner, task.id, 'queued', { attention: '' });
      }
      db.prepare('INSERT INTO superagent_computer_decisions VALUES(?,?,?,?)').run(
        owner,
        data.id,
        signature,
        data.taskId,
      );
      db.exec('RELEASE superagent_computer_decision');
    } catch (error) {
      db.exec('ROLLBACK TO superagent_computer_decision; RELEASE superagent_computer_decision');
      throw error;
    }
    if (decision.action === 'grant') await dispatch(owner, data.taskId);
    return { ...ledger.get(owner, data.taskId), ...describe(owner, data.taskId) };
  }
  const timer = setInterval(() => {
    for (const entry of db
      .prepare(
        `SELECT c.* FROM superagent_computer_tasks c JOIN superagent_tasks t
      ON t.owner=c.owner AND t.id=c.task_id WHERE t.status IN ('queued','running','waiting_user')`,
      )
      .all()) {
      try {
        sync(entry);
      } catch {
        /* A revoked project remains visible in its original task. */
      }
    }
  }, 1000);
  timer.unref();
  return {
    create,
    authorize,
    describe,
    targets,
    allowedJob,
    scopeFor,
    backgroundLease(owner, id, planId) {
      const grant = grantFor.get(owner, id);
      if (!grant || grant.plan_id !== planId) return null;
      const binding = db.prepare('SELECT * FROM superagent_computer_tasks WHERE owner=? AND grant_id=? LIMIT 1').get(owner, id);
      const scope = binding ? scopeFor({ id: binding.job_id }) : null;
      if (!scope) return null;
      try { target(owner, binding); } catch { return { ...scope, active: false }; }
      return scope;
    },
    revokeBackground(owner, planId, id) {
      const grant = grantFor.get(owner, id);
      if (!grant || grant.plan_id !== planId) throw fail(404, '后台授权不存在。');
      db.prepare('UPDATE superagent_computer_grants SET revoked_at=? WHERE owner=? AND id=?').run(now(), owner, id);
      for (const binding of db.prepare('SELECT * FROM superagent_computer_tasks WHERE owner=? AND grant_id=?').all(owner, id)) sync(binding);
    },
    stop(owner, id, revision) {
      const binding = byTask.get(owner, id);
      const task = ledger.get(owner, id);
      if (!binding || !task) throw fail(404, '电脑委派不存在。');
      if (task.revision !== revision) throw fail(409, '任务状态已更新，请重新读取。');
      const job = latestJob(binding);
      if (job) relay.cancelJob(owner, job.id);
      return report(owner, id, 'cancelled', { attention: '', report: '已请求停止电脑任务。' });
    },
    owns: (owner, id) => !!byTask.get(owner, id),
    snapshot(owner) {
      for (const entry of db
        .prepare(
          `SELECT c.* FROM superagent_computer_tasks c JOIN superagent_tasks t
        ON t.owner=c.owner AND t.id=c.task_id WHERE c.owner=? AND t.status IN ('queued','running','waiting_user')`,
        )
        .all(owner))
        sync(entry);
      return { targets: targets(owner) };
    },
    async handle(req, url, json, actor, body) {
      if (
        !['/api/superagent/computer/tasks', '/api/superagent/computer/authorize'].includes(
          url.pathname,
        )
      )
        return false;
      if (!actor?.id) throw fail(401, '请先登录账号。');
      if (req.method !== 'POST') throw fail(405, '此电脑接口需要 POST。');
      const input = await body(req, { maxBytes: 16_000 });
      json(url.pathname.endsWith('/authorize') ? 200 : 202, {
        task: await (url.pathname.endsWith('/authorize') ? authorize : create)(actor.id, input),
      });
      return true;
    },
    close() {
      clearInterval(timer);
    },
  };
}

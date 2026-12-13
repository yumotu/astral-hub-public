import { createHmac, timingSafeEqual } from 'node:crypto';
import { agentRuntimeSchema } from '../shared/agent-runtime.mjs';
import { briefingLocalParts, isBriefingTimezone } from '../shared/briefing-timing.mjs';
import { permissionsForGrant } from '../shared/computer-permissions.mjs';

const kinds = new Set(['attention', 'agenda', 'briefing', 'radar', 'memory', 'task', 'cycle']);
const taskReasons = new Map([
  ['queued', '等待执行'],
  ['running', '正在处理'],
  ['waiting_user', '等待你回复或确认'],
  ['succeeded', '已完成'],
  ['failed', '执行失败'],
  ['unknown', '结果待核对'],
  ['cancelled', '已取消'],
]);
const cycleReasons = new Map([
  ...taskReasons,
  ['waiting_user', '本期等待处理'],
  ['reserved', '已登记本期执行'],
  ['dispatching', '正在派发本期任务'],
]);
const day = 86_400_000;
const homeLimit = 3;
const idPattern = /^[A-Za-z0-9_.:-]{1,200}$/;
const asc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compare = (a, b) => asc(b.occurredAt, a.occurredAt) || asc(a.kind, b.kind) || asc(a.id, b.id);
const iso = (at) => new Date(at).toISOString();
const line = (value) => Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, 160).join('');

function jsonValue(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

// Missing or unreadable metadata cannot establish visibility for a linked record.
function readEvidence(check) {
  try {
    return check();
  } catch {
    return null;
  }
}

function item(source, kind, id, at, title, reason) {
  return {
    id,
    kind,
    occurredAt: iso(at),
    title: line(title),
    reason,
    sourceRef: { type: source, id },
    action: { type: 'open-' + source },
  };
}

function timelineQuery(params, owner, secret, asOf) {
  const seen = new Set();
  for (const [key] of params) {
    if (!['kind', 'before', 'limit'].includes(key) || seen.has(key)) return null;
    seen.add(key);
  }
  const kind = params.get('kind');
  const rawLimit = params.get('limit') ?? '20';
  if ((kind !== null && !kinds.has(kind)) || !/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50)
    return null;

  const sign = (payload) =>
    createHmac('sha256', secret)
      .update(JSON.stringify(['personal-agent.timeline.v1', owner, kind, payload]))
      .digest();
  const encode = (boundary, snapshot) => {
    const payload = Buffer.from(
      JSON.stringify([snapshot, boundary.occurredAt, boundary.kind, boundary.id]),
    ).toString('base64url');
    return payload + '.' + sign(payload).toString('base64url');
  };
  let boundary = null;
  if (seen.has('before')) {
    const match = /^([A-Za-z0-9_-]{1,1024})\.([A-Za-z0-9_-]{43})$/.exec(params.get('before'));
    if (!match) return null;
    const [, payload, signature] = match;
    const supplied = Buffer.from(signature, 'base64url');
    if (supplied.toString('base64url') !== signature || !timingSafeEqual(sign(payload), supplied))
      return null;
    const decoded = jsonValue(Buffer.from(payload, 'base64url').toString());
    if (!Array.isArray(decoded) || decoded.length !== 4) return null;
    const [snapshot, occurredAt, boundaryKind, id] = decoded;
    const canonicalTime = (value) =>
      typeof value === 'string' && Number.isFinite(Date.parse(value)) && iso(value) === value;
    if (
      !canonicalTime(snapshot) ||
      !canonicalTime(occurredAt) ||
      occurredAt > snapshot ||
      !kinds.has(boundaryKind) ||
      (kind !== null && kind !== boundaryKind) ||
      typeof id !== 'string' ||
      !idPattern.test(id)
    )
      return null;
    asOf = snapshot;
    boundary = { occurredAt, kind: boundaryKind, id };
  }
  return { asOf, boundary, kind, limit: Number(rawLimit), encode };
}

function privateJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
  });
  res.end(JSON.stringify(data));
}

export function createPersonalAgent(
  db,
  { now = Date.now, secret, computer, projectManagement, focusRadar },
) {
  function visibility(actor) {
    let targets;
    const { id: owner } = actor;
    const get = (sql, ...params) => db.prepare(sql).get(owner, ...params);
    function computerProject(
      deviceId,
      projectId,
      access = 'read',
      execute = false,
      background = false,
    ) {
      targets ??= computer.targets(owner);
      const target = targets.find((t) => t.deviceId === deviceId && t.projectId === projectId);
      if (
        !target ||
        (access === 'edit' && !target.allowWrite) ||
        (execute && !target.allowExecute) ||
        (background && !target.allowBackground)
      )
        return false;
      const grant = db
        .prepare('SELECT permissions FROM relay_projects WHERE device_id=? AND id=?')
        .get(deviceId, projectId);
      if (!grant) return false;
      const permissions = permissionsForGrant({
        ...target,
        permissions: JSON.parse(grant.permissions),
      });
      if (
        !permissions.includes('file.read') ||
        (access === 'edit' && !permissions.includes('file.write')) ||
        (execute && !permissions.includes('terminal.execute'))
      )
        return false;
      try {
        projectManagement.assertSelectable(actor, { origin: 'computer', deviceId, projectId });
        return true;
      } catch (error) {
        if (error.status === 409) return false;
        throw error;
      }
    }
    function conversation(id) {
      const rows = db
        .prepare(
          'SELECT origin,runtime FROM agent_conversation_bindings WHERE owner=? AND conversation_id=?',
        )
        .all(owner, id);
      // Legacy namespaces can reuse an ID. An unqualified link must identify one target.
      if (rows.length !== 1) return false;
      const { origin, runtime } = rows[0];
      const parsed = agentRuntimeSchema.safeParse(jsonValue(runtime));
      if (!parsed.success) return false;
      const { transport, deviceId, projectId } = parsed.data;
      if (origin === 'server' && transport === 'server' && projectId === null)
        return !get(
          'SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?',
          id,
        );
      if (origin === 'computer' && transport === 'astral-relay')
        return (
          !get('SELECT 1 FROM relay_closed_conversations WHERE owner=? AND id=?', id) &&
          computerProject(deviceId, projectId)
        );
      return false;
    }
    function task(row) {
      if (row.device_id) {
        return (
          row.project_id === row.computer_project_id &&
          !get(
            'SELECT 1 FROM relay_closed_conversations WHERE owner=? AND id=?',
            row.conversation_id,
          ) &&
          computerProject(
            row.device_id,
            row.computer_project_id,
            row.access,
            row.execute,
            !!row.plan_id,
          )
        );
      }
      // Pi server ACLs and DPH workspace membership live in their runtimes. Cached
      // project labels, ownership of a report, and a historic binding cannot prove read access.
      if (row.project_id !== null || row.dph_task || row.runtime === 'Remote') return false;
      return !row.conversation_id || conversation(row.conversation_id);
    }
    return { computerProject, conversation, task };
  }

  const taskSelect = `
    SELECT t.id,t.title,t.status,t.runtime,t.project_id,t.conversation_id,t.updated_at,
      c.device_id,c.project_id AS computer_project_id,c.access,c.execute,c.plan_id,c.state AS computer_state,
      c.job_id,j.status AS job_status,j.state AS job_state,d.task_id AS dph_task,p.pi_id,n.state AS pi_state
    FROM superagent_tasks t
    LEFT JOIN superagent_computer_tasks c ON c.owner=t.owner AND c.task_id=t.id
    LEFT JOIN relay_jobs j ON j.owner=c.owner AND j.id=c.job_id AND j.device_id=c.device_id AND j.project_id=c.project_id
    LEFT JOIN superagent_dph_tasks d ON d.owner=t.owner AND d.task_id=t.id
    LEFT JOIN superagent_pi_tasks p ON p.owner=t.owner AND p.task_id=t.id
    LEFT JOIN pi_tasks n ON n.owner=p.owner AND n.id=p.pi_id AND n.conversation_id=t.conversation_id`;
  function waiting(row) {
    if (row.status !== 'waiting_user') return false;
    if (row.device_id) {
      if (row.computer_state === 'prepared')
        return (
          row.job_status === null &&
          (row.access === 'edit' || row.execute) &&
          !computer.scopeFor({ id: row.job_id })?.active
        );
      if (row.job_status !== 'running' || !pendingQuestion(jsonValue(row.job_state))) return false;
      try {
        computer.allowedJob({ id: row.job_id });
        return true;
      } catch (error) {
        if (error.status === 403) return false;
        throw error;
      }
    }
    if (!row.pi_id) return true; // A legacy task may have its own explicit status receipt.
    const state = jsonValue(row.pi_state);
    return state?.status === 'running' && pendingQuestion(state);
  }

  function pendingQuestion(state) {
    const requests = state?.uiRequests;
    return Array.isArray(requests) && requests.some((request) => request?.status === 'pending');
  }

  function visibleCycle(config, see) {
    const target = config?.target;
    if (!target || typeof config.name !== 'string') return false;
    if (target.kind === 'computer') {
      if (
        !see.computerProject(target.deviceId, target.projectId, target.access, target.execute, true)
      )
        return false;
    } else if (
      target.kind !== 'server' ||
      target.projectId != null ||
      (target.runtime ?? 'Pi') !== 'Pi'
    ) {
      return false;
    }
    return !config.conversationId || see.conversation(config.conversationId);
  }

  function visibleRadarTarget(target, owner, see) {
    if (target?.type === 'assistant') return see.conversation(target.conversationId);
    if (target?.type === 'superagent-briefing')
      return !!db
        .prepare('SELECT 1 FROM personal_briefing_runs WHERE owner=? AND id=?')
        .get(owner, target.runId);
    if (target?.type === 'superagent-cycle') {
      const run = db
        .prepare('SELECT config FROM personal_schedule_runs WHERE owner=? AND id=?')
        .get(owner, target.runId);
      return !!run && visibleCycle(jsonValue(run.config), see);
    }
    return target === null || target.type === 'mail';
  }

  const readers = {
    *task({ owner, maxAt, home, see }) {
      const rows = db
        .prepare(
          taskSelect +
            `
        WHERE t.owner=? AND t.updated_at<=? ${home ? "AND t.status='waiting_user'" : ''}
        ORDER BY t.updated_at DESC,t.id`,
        )
        .iterate(owner, maxAt);
      for (const row of rows) {
        if (!taskReasons.has(row.status) || !see.task(row)) continue;
        const attention = waiting(row);
        if (home && !attention) continue;
        yield item(
          'task',
          attention ? 'attention' : 'task',
          row.id,
          row.updated_at,
          row.title,
          row.status === 'waiting_user' && !attention
            ? '执行状态待核对'
            : taskReasons.get(row.status),
        );
      }
    },
    *agenda({ owner, maxAt, home }) {
      let rows, local;
      if (home) {
        const savedTimezone = readEvidence(
          () =>
            db.prepare('SELECT timezone FROM personal_briefing_schedules WHERE owner=?').get(owner)
              ?.timezone,
        );
        const timezone =
          typeof savedTimezone === 'string' && isBriefingTimezone(savedTimezone)
            ? savedTimezone
            : 'Asia/Shanghai';
        const at = Date.parse(maxAt);
        local = briefingLocalParts(at, timezone);
        const endDate = iso(Date.parse(local.date) + 7 * day).slice(0, 10);
        rows = db
          .prepare(
            `SELECT id,kind,title,date,time,done,updated_at FROM superagent_agenda_items
          WHERE owner=? AND updated_at<=? AND archived_at IS NULL AND done=0 AND date<=?
            AND (kind='todo' OR date>? OR (date=? AND (time IS NULL OR time>=?)))
          ORDER BY date,time,id`,
          )
          .iterate(owner, maxAt, endDate, local.date, local.date, local.time.slice(0, 5));
      } else {
        rows = db
          .prepare(
            `SELECT id,kind,title,date,time,done,updated_at FROM superagent_agenda_items
          WHERE owner=? AND updated_at<=? AND archived_at IS NULL ORDER BY updated_at DESC,id`,
          )
          .iterate(owner, maxAt);
      }
      for (const row of rows) {
        const overdue =
          local &&
          row.kind === 'todo' &&
          (row.date < local.date ||
            (row.date === local.date && row.time && row.time < local.time.slice(0, 5)));
        const due = row.date ? [row.date, row.time].filter(Boolean).join(' ') : '';
        const status = row.done
          ? '已完成'
          : overdue
            ? '已逾期'
            : row.kind === 'todo'
              ? '待办'
              : '日程';
        yield item(
          'agenda',
          'agenda',
          row.id,
          row.updated_at,
          row.title,
          [status, due].filter(Boolean).join(' · '),
        );
      }
    },
    *briefing({ owner, maxAt, home }) {
      const rows = db
        .prepare(
          `
        SELECT b.id,b.status,b.finished_at FROM personal_briefing_runs b
        WHERE b.owner=? AND b.finished_at<=? ${
          home
            ? `AND b.kind='scheduled' AND b.status='succeeded' AND EXISTS (
          SELECT 1 FROM app_notifications n WHERE n.owner=b.owner AND n.dedupe='personal-briefing:' || b.slot
          AND n.read_at IS NULL AND CASE WHEN json_valid(n.payload)
            THEN json_extract(n.payload,'$.target.type')='superagent-briefing'
              AND json_extract(n.payload,'$.target.runId')=b.id END)`
            : ''
        }
        ORDER BY b.finished_at DESC,b.id`,
        )
        .iterate(owner, Date.parse(maxAt));
      for (const row of rows)
        yield item(
          'briefing',
          'briefing',
          row.id,
          row.finished_at,
          '个人简报',
          home ? '有一份未读简报' : row.status === 'succeeded' ? '简报已生成' : '简报生成失败',
        );
    },
    *radar({ owner, maxAt, home, see }) {
      // The original radar only opens its recent, saved and unread snapshot.
      const rows = focusRadar
        .snapshot(owner)
        .items.filter((row) => row.observedAt <= maxAt && (!home || row.readAt === null))
        .sort((a, b) => asc(b.observedAt, a.observedAt) || asc(a.id, b.id));
      const notices = new Set();
      for (const row of rows) {
        if (!readEvidence(() => visibleRadarTarget(row.target, owner, see))) continue;
        if (home) {
          if (notices.has(row.noticeId)) continue;
          notices.add(row.noticeId);
        }
        yield item(
          'radar',
          'radar',
          row.id,
          row.observedAt,
          row.title,
          home ? '有一条未读关注动态' : '关注规则命中',
        );
      }
    },
    *memory({ owner, maxAt, see }) {
      const rows = db
        .prepare(
          `SELECT id,key,scope,updated FROM account_memories
        WHERE owner=? AND deleted=0 AND updated<=? ORDER BY updated DESC,id`,
        )
        .iterate(owner, Date.parse(maxAt));
      for (const row of rows) {
        if (row.scope !== 'account') {
          const relayScope = /^computer:([^:]+):([^:]+)$/.exec(row.scope);
          if (!relayScope || !readEvidence(() => see.computerProject(relayScope[1], relayScope[2])))
            continue;
        }
        yield item('memory', 'memory', row.id, row.updated, row.key, '已保存的记忆');
      }
    },
    *cycle({ owner, maxAt, see }) {
      const rows = db
        .prepare(
          `SELECT id,config,status,
          COALESCE(finished_at,started_at,scheduled_at) AS occurred_at
        FROM personal_schedule_runs WHERE owner=? AND occurred_at<=? ORDER BY occurred_at DESC,id`,
        )
        .iterate(owner, Date.parse(maxAt));
      for (const row of rows) {
        const config = jsonValue(row.config);
        if (!cycleReasons.has(row.status) || !readEvidence(() => visibleCycle(config, see)))
          continue;
        yield item(
          'cycle',
          'cycle',
          row.id,
          row.occurred_at,
          config.name,
          cycleReasons.get(row.status),
        );
      }
    },
  };

  function collect(actor, sources, query, home = false) {
    const statuses = {},
      lists = {};
    const see = visibility(actor);
    const maxAt = query.boundary?.occurredAt ?? query.asOf;
    const limit = home ? homeLimit : query.limit + 1;
    for (const source of sources) {
      try {
        const selected = [];
        for (const entry of readers[source]({ owner: actor.id, maxAt, home, see })) {
          if (query.kind && entry.kind !== query.kind) continue;
          if (query.boundary && compare(entry, query.boundary) <= 0) continue;
          // Tasks can mix two kinds at the same millisecond. Finish that group before slicing.
          if (selected.length >= limit && entry.occurredAt !== selected.at(-1).occurredAt) break;
          selected.push(entry);
          if (home && selected.length === limit) break;
        }
        lists[source] = home ? selected : selected.sort(compare).slice(0, limit);
        statuses[source] = 'ok';
      } catch {
        statuses[source] = 'unavailable';
      }
    }
    return { statuses, lists };
  }

  return {
    // Internal reads share the exact same visibility checks as the home page.
    // In particular, reading waiting tasks must never refresh an executor.
    readForPlanning(actor, source, asOf) {
      if (!['task', 'briefing', 'radar', 'memory', 'cycle'].includes(source))
        throw new RangeError('未知来源');
      const { lists, statuses } = collect(
        actor, [source], { asOf, limit: 8 }, !['memory', 'cycle'].includes(source),
      );
      if (statuses[source] !== 'ok') throw new Error('来源暂不可读');
      return lists[source].slice(0, 8);
    },
    handle(req, url, res, actor) {
      const home = url.pathname === '/api/personal-agent/home';
      if (!home && url.pathname !== '/api/personal-agent/timeline') return false;
      if (!actor) privateJson(res, 401, { error: '请先登录账号。' });
      else if (req.method !== 'GET') privateJson(res, 405, { error: '请求方法不支持。' });
      else {
        const asOf = iso(now());
        if (home) {
          if (url.search) privateJson(res, 400, { error: '首页请求参数无效。' });
          else {
            const { statuses, lists } = collect(
              actor,
              ['task', 'agenda', 'briefing', 'radar'],
              { asOf },
              true,
            );
            const updates = [...(lists.briefing ?? []), ...(lists.radar ?? [])].sort(compare);
            const cards = [...(lists.task ?? []), ...(lists.agenda ?? []), ...updates].slice(
              0,
              homeLimit,
            );
            privateJson(res, 200, { asOf, cards, sources: statuses });
          }
        } else {
          const query = timelineQuery(url.searchParams, actor.id, secret, asOf);
          if (!query) privateJson(res, 400, { error: '时间线筛选或游标无效，请刷新后重试。' });
          else {
            const sources = query.kind
              ? [query.kind === 'attention' ? 'task' : query.kind]
              : Object.keys(readers);
            const { statuses, lists } = collect(actor, sources, query);
            const all = Object.values(lists).flat().sort(compare);
            const items = all.slice(0, query.limit);
            const next = all.length > items.length ? query.encode(items.at(-1), query.asOf) : null;
            privateJson(res, 200, { items, next, asOf: query.asOf, sources: statuses });
          }
        }
      }
      return true;
    },
  };
}

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { briefingLocalParts as localParts, briefingOccurrence as occurrence, isBriefingTimezone } from '../shared/briefing-timing.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const defaultTimezone = 'Asia/Shanghai';
const timezoneSchema = z.string().trim().min(1).max(100).refine(isBriefingTimezone, '请选择有效的 IANA 时区。');

export const personalBriefingScheduleSchema = z.object({
  revision: z.number().int().nonnegative(),
  cadence: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(1).max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: timezoneSchema,
  enabled: z.boolean(),
}).strict();
export const personalBriefingRunSchema = z.object({ id: z.string().uuid() }).strict();

const iso = (timestamp) => new Date(timestamp).toISOString();
const dateStart = (date) => Date.parse(`${date}T00:00:00Z`);
const addDays = (date, count) => iso(dateStart(date) + count * day).slice(0, 10);

function publicSchedule(row) {
  return row ? {
    cadence: row.cadence, weekday: row.weekday, time: row.time, timezone: row.timezone,
    enabled: Boolean(row.enabled), revision: row.revision,
    nextRunAt: row.next_run_at === null ? null : iso(row.next_run_at),
  } : null;
}

function publicRun(row) {
  return {
    id: row.id, status: row.status, kind: row.kind, startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at), report: row.report,
  };
}

const oneLine = (value, max = 120) => Array.from(String(value ?? '').replace(/\s+/gu, ' ').trim()).slice(0, max).join('');

function makeReport(owner, agenda, goals, at, { cadence, timezone }) {
  const today = localParts(at, timezone).date;
  const items = agenda.briefItems(owner, today, addDays(today, 7));
  const events = items.filter((item) => item.kind === 'event');
  const todos = items.filter((item) => item.kind === 'todo' && !item.done);
  const near = todos.filter((item) => item.date && item.date >= today);
  const overdue = todos.filter((item) => item.date && item.date < today).reverse();
  const undated = todos.filter((item) => !item.date);
  const todoOrder = [...near.slice(0, 6), ...overdue.slice(0, 4), ...undated.slice(0, 2),
    ...near.slice(6), ...overdue.slice(4), ...undated.slice(2)];
  const activeGoals = (goals?.list(owner) ?? []).filter((goal) => goal.status === 'active');
  const timed = (item) => `${item.time ? `${item.time} ` : ''}${oneLine(item.title)}`;
  const formatTodo = (item) => {
    if (!item.date) return `未排期 · ${oneLine(item.title)}`;
    if (item.date < today) return `逾期 ${item.date} · ${timed(item)}`;
    return `${item.date === today ? '今天' : item.date} · ${timed(item)}`;
  };
  const formatGoal = (goal) => {
    const next = (goal.steps ?? []).find((step) => step.status === 'active') ??
      (goal.steps ?? []).find((step) => step.status === 'pending');
    return `${oneLine(goal.title)}${next ? ` · 下一步 ${oneLine(next.title, 80)}` : ''}`;
  };
  const section = (label, rows, format, limit) => [
    `${label}（${rows.length}）`,
    ...(rows.length ? rows.slice(0, limit).map((row) => `• ${format(row)}`) : ['暂无事项']),
    ...(rows.length > limit ? [`另有 ${rows.length - limit} 项，可在日历、待办或目标中查看。`] : []),
  ].join('\n');
  return [
    `${cadence === 'weekly' ? '每周简报' : '每日简报'} · ${today}（${timezone}）`,
    section('今日安排', events.filter((item) => item.date === today), timed, 8),
    section('待办摘要', todoOrder, formatTodo, 12),
    section('未来 7 天的安排', events.filter((item) => item.date > today), (item) => `${item.date} · ${timed(item)}`, 8),
    section('进行中目标', activeGoals, formatGoal, 5),
  ].join('\n\n');
}

export function createPersonalBriefings(db, {
  now = Date.now, agenda, goals, notifications, start = true, intervalMs = 15_000,
} = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_briefing_schedules(
    owner TEXT PRIMARY KEY, cadence TEXT NOT NULL, weekday INTEGER NOT NULL, time TEXT NOT NULL,
    timezone TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL, next_run_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS personal_briefing_schedules_due
    ON personal_briefing_schedules(next_run_at) WHERE enabled=1;
  CREATE TABLE IF NOT EXISTS personal_briefing_runs(
    owner TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, slot TEXT, status TEXT NOT NULL,
    started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL, report TEXT NOT NULL,
    PRIMARY KEY(owner,id), UNIQUE(owner,slot)
  );
  CREATE INDEX IF NOT EXISTS personal_briefing_runs_recent
    ON personal_briefing_runs(owner,started_at DESC);
  CREATE INDEX IF NOT EXISTS personal_briefing_runs_manual
    ON personal_briefing_runs(owner,started_at DESC) WHERE kind='manual';`);
  const readSchedule = db.prepare('SELECT * FROM personal_briefing_schedules WHERE owner=?');
  const updateSchedule = db.prepare(`INSERT INTO personal_briefing_schedules VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET cadence=excluded.cadence,weekday=excluded.weekday,time=excluded.time,
    timezone=excluded.timezone,enabled=excluded.enabled,revision=excluded.revision,next_run_at=excluded.next_run_at`);
  const dueSchedules = db.prepare(`SELECT * FROM personal_briefing_schedules
    WHERE enabled=1 AND next_run_at<=? ORDER BY next_run_at,owner LIMIT 30`);
  const advance = db.prepare('UPDATE personal_briefing_schedules SET next_run_at=? WHERE owner=? AND revision=?');
  const readRuns = db.prepare(`SELECT * FROM personal_briefing_runs
    WHERE owner=? ORDER BY started_at DESC,rowid DESC LIMIT 30`);
  const byId = db.prepare('SELECT * FROM personal_briefing_runs WHERE owner=? AND id=?');
  const bySlot = db.prepare('SELECT id FROM personal_briefing_runs WHERE owner=? AND slot=?');
  const recentManual = db.prepare(`SELECT COUNT(*) as total FROM personal_briefing_runs
    WHERE owner=? AND kind='manual' AND started_at>?`);
  const saveRun = db.prepare('INSERT INTO personal_briefing_runs VALUES(?,?,?,?,?,?,?,?)');

  function inTransaction(work) {
    db.exec('SAVEPOINT personal_briefings');
    try {
      const result = work();
      db.exec('RELEASE personal_briefings');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO personal_briefings; RELEASE personal_briefings');
      throw error;
    }
  }

  function snapshot(owner, runId) {
    const runs = readRuns.all(owner);
    if (runId && !runs.some(({ id }) => id === runId)) {
      const run = byId.get(owner, runId);
      if (run) runs.push(run);
    }
    return { schedule: publicSchedule(readSchedule.get(owner)), runs: runs.map(publicRun) };
  }

  function save(owner, input) {
    const next = personalBriefingScheduleSchema.parse(input);
    return inTransaction(() => {
      const current = readSchedule.get(owner);
      const enabled = Number(next.enabled);
      if (current && current.cadence === next.cadence && current.weekday === next.weekday &&
          current.time === next.time && current.timezone === next.timezone && current.enabled === enabled)
        return snapshot(owner);
      if ((current?.revision ?? 0) !== next.revision) throw fail(409, '简报计划已更新，请刷新后再保存。');
      const timingChanged = !current || !current.enabled || current.cadence !== next.cadence ||
        current.time !== next.time || current.timezone !== next.timezone ||
        (next.cadence === 'weekly' && current.weekday !== next.weekday);
      const nextRun = !enabled ? null : timingChanged ? occurrence(next, now(), 1).at : current.next_run_at;
      updateSchedule.run(owner, next.cadence, next.weekday, next.time, next.timezone, enabled, next.revision + 1, nextRun);
      return snapshot(owner);
    });
  }

  function execute(owner, id, kind, at, schedule, slot = null) {
    let report;
    let status = 'succeeded';
    try {
      report = makeReport(owner, agenda, goals, at, schedule);
    } catch {
      status = 'failed';
      report = '读取日历、待办或目标时出错。请稍后手动生成简报。';
    }
    if (kind === 'scheduled' && status === 'succeeded') {
      try {
        notifications.publish(owner, {
          kind: 'briefing', title: 'SuperAgent 简报已更新', body: '打开星屿查看本次简报。',
          target: { type: 'superagent-briefing', runId: id },
        }, `personal-briefing:${slot}`);
      } catch {
        status = 'failed';
        report = `简报已生成，通知暂时未能写入。\n\n${report}`;
      }
    }
    saveRun.run(owner, id, kind, slot, status, at, now(), report);
  }

  function runNow(owner, input) {
    const { id } = personalBriefingRunSchema.parse(input);
    return inTransaction(() => {
      const prior = byId.get(owner, id);
      if (prior) {
        if (prior.kind !== 'manual') throw fail(409, '该简报编号已用于计划任务。');
        return snapshot(owner, id);
      }
      const at = now();
      if (recentManual.get(owner, at - minute).total >= 6 || recentManual.get(owner, at - day).total >= 24)
        throw fail(429, '手动简报限每分钟 6 次、每 24 小时 24 次，请稍后再试。');
      const schedule = readSchedule.get(owner) ?? { timezone: defaultTimezone, cadence: 'daily' };
      execute(owner, id, 'manual', at, schedule);
      return snapshot(owner);
    });
  }

  function tick() {
    const at = now();
    for (const { owner } of dueSchedules.all(at)) {
      inTransaction(() => {
        const schedule = readSchedule.get(owner);
        if (!schedule?.enabled || schedule.next_run_at > at) return;
        const slot = occurrence(schedule, at, -1).date;
        if (!bySlot.get(owner, slot)) execute(owner, randomUUID(), 'scheduled', at, schedule, slot);
        advance.run(occurrence(schedule, at, 1).at, owner, schedule.revision);
      });
    }
  }

  const timer = start ? setInterval(() => {
    try { tick(); } catch { /* Retry storage availability on the next tick. */ }
  }, intervalMs) : null;
  timer?.unref();

  return {
    snapshot, save, runNow, tick,
    async handle(req, url, json, actor, body) {
      const { pathname } = url;
      if (!['/api/superagent/briefing', '/api/superagent/briefing/run'].includes(pathname)) return false;
      if (!actor?.id) throw fail(401, '请先登录独立账号。');
      if (req.method === 'GET' && pathname === '/api/superagent/briefing') {
        const requested = url.searchParams.get('run');
        const runId = requested === null ? undefined : personalBriefingRunSchema.parse({ id: requested }).id;
        json(200, snapshot(actor.id, runId));
      } else if (req.method === 'PUT' && pathname === '/api/superagent/briefing') {
        json(200, save(actor.id, await body(req, { maxBytes: 2048 })));
      } else if (req.method === 'POST' && pathname === '/api/superagent/briefing/run') {
        json(200, runNow(actor.id, await body(req, { maxBytes: 2048 })));
      } else throw fail(404, '简报接口不存在。');
      return true;
    },
    close() { clearInterval(timer); },
  };
}

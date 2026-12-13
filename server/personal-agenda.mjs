import { createHash } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { agendaCapacity, maxActiveItems } from '../shared/agenda-capacity.mjs';
import { focusChanged, checkFocusMove, focusScheduleChanged, moveIdentity } from '../shared/pa-focus-overlap.mjs';

const idSchema = z.string().uuid();
const dateSchema = z.iso.date().refine((date) => date >= '0001-01-01', '日期格式不正确。');
const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '时间应为 HH:MM。');
const titleSchema = z.string().trim().min(1).max(160);
const notesSchema = z.string().trim().max(2000);
const revisionSchema = z.number().int().positive();
const dayMs = 86_400_000;
const briefGroupLimit = 10;

export const agendaListSchema = z
  .object({ from: dateSchema.optional(), to: dateSchema.optional() })
  .strict()
  .refine(({ from, to }) => (!from && !to) || (
    !!from && !!to && from <= to && (Date.parse(to) - Date.parse(from)) / dayMs < 93
  ), '请提供有效的起止日期，范围最多 93 天。');

export const agendaCreateSchema = z
  .object({
    id: idSchema,
    kind: z.enum(['event', 'todo']),
    title: titleSchema,
    date: dateSchema.nullable().default(null),
    time: timeSchema.nullable().default(null),
    notes: notesSchema.default(''),
  })
  .strict()
  .refine(({ kind, date }) => kind !== 'event' || date !== null, '日程必须指定日期。')
  .refine(({ date, time }) => time === null || date !== null, '设置时间前请先选择日期。');

export const agendaUpdateSchema = z
  .object({
    revision: revisionSchema,
    title: titleSchema.optional(),
    date: dateSchema.nullable().optional(),
    time: timeSchema.nullable().optional(),
    notes: notesSchema.optional(),
    done: z.boolean().optional(),
    focusOverlaps: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict()
  .refine(({ revision, focusOverlaps, ...fields }) => Object.keys(fields).length > 0, '请至少修改一个事项字段。');

export const agendaArchiveSchema = z.object({ revision: revisionSchema }).strict();

export const agendaCalendarSyncStatuses = /** @type {const} */ (['synced', 'denied', 'unsupported', 'failed']);
// Writing the phone calendar is silent by the owner's decision; the revision keeps a repeated request from applying twice.
export const agendaCalendarSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    enabled: z.boolean().optional(),
    includeNotes: z.boolean().optional(),
    reminderMinutes: z.number().int().min(1).max(43_200).nullable().optional(),
  })
  .strict()
  .refine(({ revision, ...fields }) => Object.keys(fields).length > 0, '请至少修改一个同步设置。');
export const agendaCalendarReportSchema = z
  .object({ status: z.enum(agendaCalendarSyncStatuses), count: z.number().int().min(0).max(maxActiveItems).optional() })
  .strict()
  .refine(({ status, count }) => status !== 'synced' || count !== undefined, '请带上同步的日程数量。');

function creationDigest({ kind, title, date, time, notes }) {
  return createHash('sha256').update(JSON.stringify([kind, title, date, time, notes])).digest('hex');
}

function publicItem(row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    date: row.date,
    time: row.time,
    notes: row.notes,
    done: Boolean(row.done),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createPersonalAgenda(db, { now = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS superagent_agenda_items (
    owner TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,
    date TEXT,time TEXT,notes TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
    archived_at TEXT,creation_digest TEXT NOT NULL,PRIMARY KEY(owner,id),
    CHECK(kind IN ('event','todo')),CHECK(done IN (0,1)),
    CHECK(kind = 'todo' OR (date IS NOT NULL AND done = 0)),
    CHECK(time IS NULL OR date IS NOT NULL)
  );
  CREATE INDEX IF NOT EXISTS superagent_agenda_active_date
    ON superagent_agenda_items(owner,date,time,id) WHERE archived_at IS NULL;
  CREATE INDEX IF NOT EXISTS superagent_agenda_pending_kind_date
    ON superagent_agenda_items(owner,kind,date,time,id) WHERE archived_at IS NULL AND done=0;
  CREATE TABLE IF NOT EXISTS superagent_agenda_calendar (
    owner TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
    include_notes INTEGER NOT NULL DEFAULT 0 CHECK(include_notes IN (0,1)),reminder_minutes INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL,
    last_status TEXT,last_count INTEGER,last_synced_at TEXT,
    CHECK(last_status IS NULL OR last_status IN ('synced','denied','unsupported','failed')),
    CHECK(last_status IS NULL OR last_synced_at IS NOT NULL)
  );`);

  const active = 'archived_at IS NULL';
  const pending = `${active} AND done=0`;
  const order = 'ORDER BY date IS NULL,date,time,created_at,id';
  const base = 'SELECT * FROM superagent_agenda_items WHERE owner=?';
  const byId = db.prepare(`${base} AND id=?`);
  const entries = db.prepare(`${base} AND ${active} ${order}`);
  const inRange = db.prepare(`${base} AND ${active} AND (date IS NULL OR date BETWEEN ? AND ?) ${order}`);
  const datedForBrief = db.prepare(`${base} AND ${pending} AND kind=? AND date BETWEEN ? AND ? ${order} LIMIT ?`);
  const overdueForBrief = db.prepare(`${base} AND ${pending} AND kind='todo' AND date<? ORDER BY date DESC,time,created_at,id LIMIT ?`);
  const undatedForBrief = db.prepare(`${base} AND ${pending} AND kind='todo' AND date IS NULL ORDER BY created_at,id LIMIT ?`);
  const insert = db.prepare(`INSERT INTO superagent_agenda_items
    (owner,id,kind,title,date,time,notes,created_at,updated_at,creation_digest)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE (
      SELECT count(*) FROM superagent_agenda_items WHERE owner=? AND ${active}
    ) < ? ON CONFLICT(owner,id) DO NOTHING`);
  const patch = db.prepare(`UPDATE superagent_agenda_items SET title=?,date=?,time=?,notes=?,done=?,
    updated_at=?,revision=revision+1 WHERE owner=? AND id=? AND revision=? AND ${active}`);
  const markArchived = db.prepare(`UPDATE superagent_agenda_items SET archived_at=?,updated_at=?,
    revision=revision+1 WHERE owner=? AND id=? AND revision=? AND ${active}`);
  const calendarById = db.prepare('SELECT * FROM superagent_agenda_calendar WHERE owner=?');
  const insertCalendar = db.prepare(`INSERT INTO superagent_agenda_calendar
    (owner,enabled,include_notes,reminder_minutes,revision,updated_at) VALUES (?,?,?,?,1,?)
    ON CONFLICT(owner) DO NOTHING`);
  const patchCalendar = db.prepare(`UPDATE superagent_agenda_calendar SET enabled=?,include_notes=?,
    reminder_minutes=?,updated_at=?,revision=revision+1 WHERE owner=? AND revision=?`);
  const reportCalendar = db.prepare(`UPDATE superagent_agenda_calendar
    SET last_status=?,last_count=?,last_synced_at=? WHERE owner=?`);

  function get(owner, id) {
    const row = byId.get(owner, id);
    if (!row) throw fail(404, '事项不存在。');
    return row;
  }

  function assertRevision(row, revision) {
    if (row.revision !== revision) throw fail(409, '事项已更新，请刷新后重试。');
  }

  function list(owner, input = {}) {
    const { from, to } = agendaListSchema.parse(input);
    return (from ? inRange.all(owner, from, to) : entries.all(owner)).map(publicItem);
  }

  function create(owner, input) {
    const { id, kind, title, date, time, notes } = agendaCreateSchema.parse(input);
    const digest = creationDigest({ kind, title, date, time, notes });
    const at = new Date(now()).toISOString();
    insert.run(owner, id, kind, title, date, time, notes, at, at, digest, owner, maxActiveItems);
    const row = byId.get(owner, id);
    if (!row) throw Object.assign(fail(409, agendaCapacity.error), { code: agendaCapacity.code });
    if (row.archived_at) throw fail(409, '事项编号已归档，请使用新编号。');
    if (row.creation_digest !== digest) throw fail(409, '事项编号已用于其他内容。');
    return publicItem(row);
  }

  function update(owner, rawId, input) {
    const id = idSchema.parse(rawId);
    const change = agendaUpdateSchema.parse(input);
    if (change.focusOverlaps === undefined) return applyUpdate(owner, id, change);
    // Check both the edited revision and the exact overlaps in one SQLite
    // snapshot. A competing writer cannot slip in between check and patch.
    db.exec('SAVEPOINT agenda_focus_move');
    try {
      const item = applyUpdate(owner, id, change);
      db.exec('RELEASE agenda_focus_move');
      return item;
    } catch (error) {
      db.exec('ROLLBACK TO agenda_focus_move; RELEASE agenda_focus_move');
      throw error;
    }
  }

  function applyUpdate(owner, id, change) {
    const row = get(owner, id);
    if (row.archived_at) throw fail(404, '事项不存在。');
    assertRevision(row, change.revision);

    const title = change.title ?? row.title;
    const date = change.date === undefined ? row.date : change.date;
    const time = change.time === undefined ? (date === null ? null : row.time) : change.time;
    const notes = change.notes ?? row.notes;
    const done = Number(change.done ?? Boolean(row.done));
    if (row.kind === 'event' && date === null) throw fail(400, '日程必须指定日期。');
    if (row.kind === 'event' && done) throw fail(400, '只有待办事项可以标记为完成。');
    if (date === null && time !== null) throw fail(400, '设置时间前请先选择日期。');
    if (change.focusOverlaps !== undefined) {
      const target = { id, revision: row.revision, kind: row.kind, date, time, notes };
      if (!focusScheduleChanged(row, target)) throw fail(400, '当前修改不适用专注改期。');
      const { proof } = checkFocusMove(list(owner), target);
      if (createHash('sha256').update(moveIdentity(target, proof)).digest('hex') !== change.focusOverlaps)
        throw Object.assign(fail(409, focusChanged.error), { code: focusChanged.code });
    }
    if (title === row.title && date === row.date && time === row.time && notes === row.notes && done === row.done)
      return publicItem(row);

    const at = new Date(now()).toISOString();
    const written = patch.run(title, date, time, notes, done, at, owner, id, change.revision);
    if (!written.changes) throw fail(409, '事项已更新，请刷新后重试。');
    return publicItem({ ...row, title, date, time, notes, done, updated_at: at, revision: row.revision + 1 });
  }

  function archive(owner, rawId, input) {
    const id = idSchema.parse(rawId);
    const { revision } = agendaArchiveSchema.parse(input);
    const row = get(owner, id);
    if (row.archived_at && revision === row.revision - 1) return publicItem(row);
    if (row.archived_at) throw fail(404, '事项不存在。');
    assertRevision(row, revision);
    const at = new Date(now()).toISOString();
    const written = markArchived.run(at, at, owner, id, revision);
    if (!written.changes) throw fail(409, '事项已更新，请刷新后重试。');
    return publicItem({ ...row, updated_at: at, revision: row.revision + 1 });
  }

  function briefItems(owner, from, to) {
    agendaListSchema.parse({ from, to });
    if (!from || !to) throw fail(400, '请提供简报日期范围。');
    return [
      ...datedForBrief.all(owner, 'event', from, to, briefGroupLimit),
      ...datedForBrief.all(owner, 'todo', from, to, briefGroupLimit),
      ...overdueForBrief.all(owner, from, briefGroupLimit),
      ...undatedForBrief.all(owner, briefGroupLimit),
    ].map(publicItem).sort((a, b) => (a.date ?? '9999-99-99').localeCompare(b.date ?? '9999-99-99') || (
      a.time ?? ''
    ).localeCompare(b.time ?? ''));
  }

  function calendarSync(owner) {
    const row = calendarById.get(owner);
    return {
      settings: {
        enabled: Boolean(row?.enabled),
        includeNotes: Boolean(row?.include_notes),
        reminderMinutes: row?.reminder_minutes ?? null,
        revision: row?.revision ?? 0,
        updatedAt: row?.updated_at ?? null,
      },
      lastSync: row?.last_status ? { status: row.last_status, count: row.last_count, at: row.last_synced_at } : null,
    };
  }

  function configureCalendarSync(owner, input) {
    const change = agendaCalendarSchema.parse(input);
    const row = calendarById.get(owner);
    if ((row?.revision ?? 0) !== change.revision) throw fail(409, '同步设置已更新，请重新读取。');
    const at = new Date(now()).toISOString();
    if (row) {
      patchCalendar.run(Number(change.enabled ?? Boolean(row.enabled)), Number(change.includeNotes ?? Boolean(row.include_notes)),
        change.reminderMinutes === undefined ? row.reminder_minutes : change.reminderMinutes, at, owner, change.revision);
    } else {
      insertCalendar.run(owner, Number(!!change.enabled), Number(!!change.includeNotes), change.reminderMinutes ?? null, at);
    }
    return calendarSync(owner).settings;
  }

  // A phone reports only the outcome and a count, never what the calendar contains.
  function reportCalendarSync(owner, input) {
    const report = agendaCalendarReportSchema.parse(input);
    if (!calendarById.get(owner)) return null;
    reportCalendar.run(report.status, report.count ?? null, new Date(now()).toISOString(), owner);
    return calendarSync(owner).lastSync;
  }

  async function handle(req, url, json, actor, body) {
    const path = '/api/superagent/agenda';
    if (url.pathname !== path && !url.pathname.startsWith(path + '/')) return false;
    if (!actor?.id) throw fail(401, '请登录独立账号后使用日历和待办。');
    const owner = actor.id;
    const read = () => body(req, { maxBytes: 12_000 });
    const calendar = path + '/calendar-sync';
    if (url.pathname === calendar && req.method === 'GET') json(200, calendarSync(owner));
    else if (url.pathname === calendar && req.method === 'PATCH')
      json(200, { settings: configureCalendarSync(owner, await read()) });
    else if (url.pathname === calendar + '/report' && req.method === 'POST')
      json(200, { lastSync: reportCalendarSync(owner, await read()) });
    else if (url.pathname === path && req.method === 'GET')
      json(200, { items: list(owner, Object.fromEntries(url.searchParams)) });
    else if (url.pathname === path && req.method === 'POST') {
      const input = await read();
      try {
        json(201, { item: create(owner, input) });
      } catch (error) {
        if (error.code !== agendaCapacity.code) throw error;
        json(409, agendaCapacity);
      }
    }
    else if (url.pathname === path + '/creation-receipt' && req.method === 'POST') {
      // A lost create reply may be retried after a later archive. Check only the
      // original request; do not restore the event or return archived contents.
      const input = agendaCreateSchema.parse(await read());
      const row = byId.get(owner, input.id);
      if (!row?.archived_at || row.creation_digest !== creationDigest(input))
        throw fail(409, '未能核对原日程的归档结果。');
      json(200, { receipt: { id: input.id, status: 'archived' } });
    }
    else {
      const route = url.pathname.match(/^\/api\/superagent\/agenda\/([^/]+)$/);
      if (route && req.method === 'PATCH') {
        const input = await read();
        try {
          json(200, { item: update(owner, route[1], input) });
        } catch (error) {
          if (error.code !== focusChanged.code) throw error;
          json(409, focusChanged);
        }
      }
      else if (route && req.method === 'DELETE') json(200, { item: archive(owner, route[1], await read()) });
      else throw fail(404, '日历或待办接口不存在。');
    }
    return true;
  }

  return { list, create, update, archive, briefItems, calendarSync, configureCalendarSync, reportCalendarSync, handle };
}

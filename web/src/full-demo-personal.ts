import dataset from '../../demo/superagent/dataset.json' with { type: 'json' };
import { parseComputerAuthorization } from '../../shared/computer-authorization.mjs';
import { agendaCapacity, maxActiveItems } from '../../shared/agenda-capacity.mjs';
import { focusChanged, checkFocusMove, focusScheduleChanged, moveDigest, moveIdentity } from '../../shared/pa-focus-overlap.mjs';
import { personalBriefingRunSchema, personalBriefingScheduleSchema } from '../../shared/briefing-input.mjs';
import { briefingOccurrence } from '../../shared/briefing-timing.mjs';
import type { FocusRadarSnapshot } from './FocusRadarPage';
import type { DelegatedTask } from './SuperAgentCaretaker';
import type { PaTimelineItem } from './PersonalAgentPage';
import type { DemoBody } from './full-demo-runtime.ts';
import { createDemoPlanning } from './full-demo-planning.mjs';
import { createDemoCycles } from './full-demo-cycles.mjs';

type Route = (path: string, method: string, body: DemoBody, url: URL) => Response | undefined;
type DemoTask = DelegatedTask & { input: string };
type Source = PaTimelineItem['sourceRef']['type'];
const now = () => new Date().toISOString();
const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error }, status);
const text = (input: unknown) => typeof input === 'string' ? input : '';
type Boundary = Pick<PaTimelineItem, 'occurredAt' | 'kind' | 'id'>;
const timelineKinds = new Set(['attention', 'agenda', 'briefing', 'radar', 'memory', 'task', 'cycle']);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compareTimeline = (a: Boundary, b: Boundary) =>
  compare(b.occurredAt, a.occurredAt) || compare(a.kind, b.kind) || compare(a.id, b.id);

export const demoBriefingId = '0c42d7ec-3576-4a33-8f7f-1f73dc5749b8';

export function createDemoPersonal(modules: Route) {
  const computer = dataset.computer;
  const original = dataset.tasks.find((entry) => entry.authorizationRequest)!;
  const approval = original.authorizationRequest!;
  const startedAt = now();
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const agendaItems = new Map(dataset.agenda.map((item) => [
    item.id, { ...item, date: item.date ? today : null, createdAt: startedAt, updatedAt: startedAt },
  ]));
  const agendaRequests = new Map<string, string>();
  const briefings = [{
    id: demoBriefingId, kind: 'scheduled', status: 'succeeded', startedAt, finishedAt: startedAt,
    report: '今天先核对项目材料，再参加同步会，并为三处引用补充证据。',
  }];
  let schedule = { cadence: 'daily', weekday: 1, time: '08:30', timezone: 'Asia/Shanghai',
    enabled: false, revision: 1, nextRunAt: null as string | null };
  function briefingSnapshot(id?: string) {
    const runs = briefings.slice(0, 30);
    const requested = id && briefings.find(item => item.id === id);
    if (requested && !runs.includes(requested)) runs.push(requested);
    return json({ schedule, runs });
  }

  const tasks = new Map<string, DemoTask>(dataset.tasks
    .filter((entry) => !entry.authorizationRequest)
    .map((entry) => [entry.id, {
      ...entry, origin: entry.origin as DelegatedTask['origin'], runtime: entry.runtime as DelegatedTask['runtime'],
      updatedAt: startedAt, createdAt: startedAt,
    }]));
  tasks.set(original.id, {
    ...original,
    origin: 'computer',
    runtime: 'Remote',
    conversationId: null,
    attention: '查看授权范围后，可批准任务或选择停止。',
    authorizationRequest: { ...approval, backgroundPlanId: null },
    updatedAt: startedAt,
  });
  const cycles = createDemoCycles(dataset, tasks, agendaItems);
  const receipts = new Map<string, { input: string; task: DelegatedTask }>();
  let memoryEnabled = true;
  const deletedMemories = new Set<string>();
  // Session-local cursors keep only sort keys, never copied memory content.
  const pages = new Map<string, { asOf: string; kind: string | null; boundary: Boundary }>();
  const memories = [{
    id: 'demo-memory-review',
    key: '项目回顾偏好',
    kind: 'preference',
    content: '先列风险与下一步，再补充完整背景。',
    source: { origin: 'manual' },
    scope: 'personal',
    revision: 1,
    createdAt: startedAt,
    updatedAt: startedAt,
  }];

  function finish(id: string) {
    const task = tasks.get(id);
    if (task?.status !== 'running') return;
    tasks.set(id, { ...task, status: 'succeeded', revision: (task.revision ?? 0) + 1, progress: 100,
      report: '演示任务已完成。下一步可在工作台核对结果。', updatedAt: now() });
  }

  function begin(path: string, body: DemoBody) {
    const id = text(body.id);
    const input = text(body.input).trim();
    if (!id || !input) return fail(400, '请输入要委派的任务。');
    const previous = tasks.get(id);
    if (previous) return previous.input === input ? json({ task: previous }) : fail(409, '任务编号已被使用。');
    const remote = path.endsWith('/computer/tasks');
    const task: DemoTask = {
      id, input, title: text(body.title) || input.slice(0, 120), origin: remote ? 'computer' : 'server',
      runtime: remote ? 'Remote' : 'Pi', status: remote ? 'waiting_user' : 'running',
      revision: 1, progress: 0, createdAt: now(), updatedAt: now(), report: '',
      attention: remote ? '查看范围后选择批准或停止。' : '',
      ...(remote ? {
        deviceId: computer.deviceId, projectId: computer.projectId,
        authorizationRequest: { taskId: id, deviceId: computer.deviceId, projectId: computer.projectId, access: 'read', execute: false, reason: '只读查看演示工作区。' },
      } : {}),
    };
    tasks.set(id, task);
    if (!remote) setTimeout(() => finish(id), 440);
    return json({ task }, 202);
  }

  function decide(body: DemoBody) {
    const id = text(body.id);
    const taskId = text(body.taskId);
    const words = text(body.text);
    const decision = parseComputerAuthorization(words);
    const decline = /^(拒绝|拒绝授权)$/.test(words.trim());
    const input = JSON.stringify([taskId, body.revision, words]);
    const previous = receipts.get(id);
    if (previous) return previous.input === input ? json({ task: previous.task }) : fail(409, '回执编号已被使用。');
    const task = tasks.get(taskId);
    if (!task) return fail(404, '演示任务不存在。');
    if (!id || (!decision && !decline)) return fail(400, '请选择是否授权。');
    const revoke = decision?.action === 'revoke';
    if (task.revision !== body.revision || (revoke ? !task.authorization?.active : !task.authorizationRequest))
      return fail(409, '授权或任务版本已经变化。');
    const stop = revoke || decline;
    const next: DemoTask = {
      ...task, status: stop ? 'cancelled' : 'running', progress: 0, attention: '',
      report: stop ? '已拒绝或撤销演示授权。' : '已批准演示授权，正在整理结果。',
      updatedAt: now(), revision: (task.revision ?? 0) + 1,
      authorizationRequest: undefined,
      authorization: stop ? null : { grantId: id, expiresAt: new Date(Date.now() + (decision?.minutes ?? 30) * 60_000).toISOString(), active: true },
    };
    tasks.set(task.id, next);
    receipts.set(id, { input, task: next });
    if (!stop) setTimeout(() => finish(task.id), 440);
    return json({ task: next });
  }

  function project(type: Source, id: string, title: string, reason: string, occurredAt: string, attention = false): PaTimelineItem {
    return { id: type + ':' + id, kind: attention ? 'attention' : type, title, reason, occurredAt,
      sourceRef: { type, id }, action: { type: `open-${type}` } };
  }

  const planning = createDemoPlanning(agendaItems, () => ({
    task: [...tasks.values()].filter(t => t.status === 'waiting_user')
      .map(t => project('task', t.id, t.title, t.attention || '待你核对', t.updatedAt ?? startedAt, true)),
    briefing: briefings.map(b => project('briefing', b.id, '项目简报', b.report, b.startedAt)),
    memory: memories.map(m => project('memory', m.id, m.key, '回顾已保存印象', m.updatedAt)),
    cycle: cycles.synchronize().map((r: typeof dataset.runs[number]) =>
      project('cycle', r.id, r.title, r.summary || '回顾周期记录', r.scheduledAt)),
  }));

  return (path: string, method: string, body: DemoBody, url: URL): Response | Promise<Response> | undefined => {
    if (path === '/api/personal-agent/runs' || path.startsWith('/api/personal-agent/runs/'))
      return planning(path, method, body);
    if (method === 'GET' && /^\/api\/personal-agent\/(home|timeline)$/.test(path)) {
      return (async () => {
        const asOf = now();
        const radar = await modules('/api/focus-radar', 'GET', {}, url)?.json() as FocusRadarSnapshot | undefined;
        const taskItems = [...tasks.values()].map((task) => project('task', task.id, task.title,
          task.attention || task.report || '演示任务已加入队列。', task.updatedAt ?? startedAt, task.status === 'waiting_user'));
        const agenda = [...agendaItems.values()].filter((item) => !item.done).map((item) =>
          project('agenda', item.id, item.title, item.notes || '查看日程详情。', item.updatedAt));
        const radarItems = (radar?.items ?? []).filter((item) => !item.readAt).map((item) =>
          project('radar', item.id, item.title, item.summary, item.observedAt));
        const reports = briefings.map((item) => project('briefing', item.id, '项目简报', item.report, item.startedAt));
        const sources = { task: 'ok', agenda: 'ok', briefing: 'ok', radar: 'ok', memory: 'ok', cycle: 'ok' };
        if (path.endsWith('/home')) return json({ asOf, sources, cards: [
          ...taskItems.filter((item) => item.kind === 'attention'), ...agenda, ...reports, ...radarItems,
        ].slice(0, 3) });
        const kind = url.searchParams.get('kind');
        const before = url.searchParams.get('before');
        const rawLimit = url.searchParams.get('limit') ?? '20';
        const limit = Number(rawLimit);
        for (const key of url.searchParams.keys()) {
          if (!['limit', 'before', 'kind'].includes(key) || url.searchParams.getAll(key).length > 1)
            return fail(400, '分页参数无效。');
        }
        if ((kind !== null && !timelineKinds.has(kind)) || !/^[1-9]\d?$/.test(rawLimit) || limit > 50)
          return fail(400, '分页参数无效。');
        const cursor = before ? pages.get(before) : undefined;
        if (before !== null && (!cursor || cursor.kind !== kind)) return fail(400, '分页游标无效。');
        const snapshot = cursor?.asOf ?? asOf;
        const cycleReports = cycles.synchronize().map((run: typeof dataset.runs[number]) =>
          project('cycle', run.id, run.title, run.summary || run.attention || '查看本次运行', run.scheduledAt));
        const items = [...taskItems, ...agenda, ...reports, ...cycleReports, ...radarItems, ...memories.map((memory) =>
          project('memory', memory.id, memory.key, memory.content, memory.updatedAt))]
          .filter(item => (!kind || item.kind === kind) && item.occurredAt <= snapshot &&
            (!cursor || compareTimeline(item, cursor.boundary) > 0))
          .sort(compareTimeline);
        const page = items.slice(0, limit);
        const next = items.length > limit ? crypto.randomUUID() : null;
        if (next) {
          const last = page.at(-1)!;
          if (pages.size >= 128) pages.delete(pages.keys().next().value!);
          pages.set(next, { asOf: snapshot, kind, boundary: { occurredAt: last.occurredAt, kind: last.kind, id: last.id } });
        }
        return json({ asOf: snapshot, sources, items: page, next });
      })();
    }
    if (path === '/api/superagent/tasks' && method === 'GET') return json({
      tasks: [...tasks.values()], runtimes: ['Pi', 'Remote'], attachmentRuntimes: [], computers: [computer],
      runtimeAvailability: { DPH: dataset.dph },
    });
    if (method === 'POST' && (path === '/api/superagent/tasks' || path === '/api/superagent/computer/tasks'))
      return begin(path, body);
    if (path === '/api/superagent/computer/authorize' && method === 'POST') return decide(body);
    if (path === '/api/superagent/computer/targets') return json({ computers: [computer] });
    const taskMatch = /^\/api\/superagent\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch) {
      const task = tasks.get(taskMatch[1]);
      if (method === 'GET') return json({ task: task ?? null });
      if (!task) return fail(404, '演示任务不存在。');
      if (method === 'DELETE') {
        if (task.revision !== body.revision || !['waiting_user', 'running', 'queued'].includes(task.status))
          return fail(409, '任务状态已经变化。');
        const next = { ...task, status: 'cancelled', attention: '', authorizationRequest: undefined,
          authorization: null, revision: task.revision! + 1, updatedAt: now(), report: '已停止演示任务。' };
        tasks.set(task.id, next);
        return json({ task: next });
      }
    }
    if (path === '/api/memory/settings' && method === 'PATCH') {
      memoryEnabled = body.enabled === true;
      return json({ enabled: memoryEnabled });
    }
    if (path === '/api/memory' && method === 'GET') return json({
      enabled: memoryEnabled, items: memories.filter((item) =>
        !url.searchParams.get('query') || (item.key + item.content).includes(url.searchParams.get('query')!)), next: null,
    });
    const memoryMatch = /^\/api\/memory\/([^/]+)$/.exec(path);
    if (memoryMatch || (path === '/api/memory' && method === 'POST')) {
      const index = memoryMatch ? memories.findIndex((item) => item.id === memoryMatch[1]) : -1;
      const record = memories[index];
      if (memoryMatch && !record) return fail(404, '此记忆不存在。');
      if (method === 'GET') return json({ memory: record });
      if (record && body.revision !== record.revision) return fail(409, '记忆版本已经变化。');
      if (method === 'DELETE') {
        deletedMemories.add(record!.id);
        memories.splice(index, 1);
        return json({ memory: record });
      }
      if (method === 'POST' || method === 'PATCH') {
        const key = text(body.key).trim();
        const content = text(body.content).trim();
        if (!key || !content) return fail(400, '请填写记忆标题与内容。');
        const id = record?.id ?? (text(body.id) || crypto.randomUUID());
        if (!record && (deletedMemories.has(id) || memories.some((entry) => entry.id === id)))
          return fail(409, '记忆编号已使用。');
        if (memories.some((entry) => entry.id !== id && entry.key === key)) return fail(409, '记忆标题已存在。');
        const memory = { id, key, content, kind: text(body.kind) || 'preference',
          source: { origin: 'manual' }, scope: 'personal', createdAt: record?.createdAt ?? now(), updatedAt: now(), revision: (record?.revision ?? 0) + 1 };
        if (record) memories[index] = memory;
        else memories.unshift(memory);
        return json({ memory }, record ? 200 : 201);
      }
    }
    const checkingArchive = path === '/api/superagent/agenda/creation-receipt' && method === 'POST';
    if (path === '/api/superagent/agenda' || checkingArchive) {
      if (method === 'GET') {
        const from = url.searchParams.get('from');
        const to = url.searchParams.get('to');
        return json({ items: [...agendaItems.values()].filter((item) =>
          !item.date || ((!from || item.date >= from) && (!to || item.date <= to))) });
      }
      if (method === 'POST') {
        const id = text(body.id);
        const title = text(body.title).trim();
        const date = text(body.date) || null;
        const time = text(body.time) || null;
        const kind = body.kind;
        if (!id || !title || (kind !== 'todo' && kind !== 'event') || ((kind === 'event' || time) && !date))
          return fail(400, '请填写有效的日程或待办。');
        const normalized = { id, title, kind, date, time, notes: text(body.notes).trim() };
        const previous = agendaItems.get(id);
        const receipt = JSON.stringify(normalized);
        const original = agendaRequests.get(id);
        if (checkingArchive)
          return !previous && original === receipt
            ? json({ receipt: { id, status: 'archived' } })
            : fail(409, '未能核对原日程的归档结果。');
        if (!previous && original !== undefined) return fail(409, '事项编号已归档，请使用新编号。');
        if (previous) return original === receipt ? json({ item: previous })
          : fail(409, '此事项编号已使用。');
        if (agendaItems.size >= maxActiveItems) return json(agendaCapacity, 409);
        const item = { ...normalized, kind, done: false, revision: 1, createdAt: now(), updatedAt: now() };
        agendaItems.set(id, item);
        agendaRequests.set(id, receipt);
        return json({ item }, 201);
      }
    }
    const agendaMatch = /^\/api\/superagent\/agenda\/([^/]+)$/.exec(path);
    if (agendaMatch && (method === 'PATCH' || method === 'DELETE')) {
      const item = agendaItems.get(agendaMatch[1]);
      if (!item) return fail(404, '此事项不存在。');
      if (body.revision !== item.revision) return fail(409, '此事项版本已经变化。');
      if (method === 'DELETE') {
        // Seeded agenda entries have no original client payload to acknowledge.
        if (!agendaRequests.has(item.id)) agendaRequests.set(item.id, '');
        agendaItems.delete(item.id);
        return json({ item });
      }
      const title = typeof body.title === 'string' ? body.title.trim() : item.title;
      const date = body.date === undefined ? item.date : text(body.date) || null;
      const time = body.time === undefined ? item.time : text(body.time) || null;
      if (!title || ((item.kind === 'event' || time) && !date)) return fail(400, '请填写有效的事项。');
      const updated = { ...item, title, date, time, notes: typeof body.notes === 'string' ? body.notes : item.notes,
        done: typeof body.done === 'boolean' ? body.done : item.done, revision: item.revision + 1, updatedAt: now() };
      if (body.focusOverlaps !== undefined) {
        if (!focusScheduleChanged(item, updated)) return fail(400, '当前修改不适用专注改期。');
        const target = { ...updated, revision: item.revision };
        const snapshot = () => moveIdentity(target, checkFocusMove(agendaItems.values(), target).proof);
        const before = snapshot();
        return moveDigest(before).then(digest => {
          if (agendaItems.get(item.id) !== item) return fail(409, '此事项版本已经变化。');
          if (digest !== body.focusOverlaps || snapshot() !== before) return json(focusChanged, 409);
          agendaItems.set(item.id, updated);
          return json({ item: updated });
        });
      }
      agendaItems.set(item.id, updated);
      return json({ item: updated });
    }
    if (path === '/api/superagent/briefing') {
      if (method === 'GET') {
        const requested = url.searchParams.get('run');
        if (requested === null) return briefingSnapshot();
        const target = personalBriefingRunSchema.safeParse({ id: requested });
        return target.success ? briefingSnapshot(target.data.id) : fail(400, '简报编号无效。');
      }
      if (method === 'PUT') {
        const input = personalBriefingScheduleSchema.safeParse(body);
        if (!input.success) return fail(400, '请核对简报频率、时间和时区。');
        const plan = input.data;
        const sameTime = plan.cadence === schedule.cadence && plan.time === schedule.time &&
          plan.timezone === schedule.timezone;
        const sameDay = plan.weekday === schedule.weekday;
        if (sameTime && sameDay && plan.enabled === schedule.enabled) return briefingSnapshot();
        if (plan.revision !== schedule.revision) return fail(409, '简报设置已经变化。');
        const keepNext = schedule.enabled && sameTime && (plan.cadence === 'daily' || sameDay);
        schedule = { ...plan, revision: schedule.revision + 1,
          nextRunAt: !plan.enabled ? null : keepNext ? schedule.nextRunAt :
            new Date(briefingOccurrence(plan, Date.now(), 1).at).toISOString() };
        return briefingSnapshot();
      }
    }
    if (path === '/api/superagent/briefing/run' && method === 'POST') {
      const input = personalBriefingRunSchema.safeParse(body);
      if (!input.success) return fail(400, '简报编号无效。');
      const { id } = input.data;
      const existing = briefings.find((item) => item.id === id);
      if (existing) return existing.kind === 'manual' ? briefingSnapshot(id) : fail(409, '该简报编号已用于计划任务。');
      const run = { id, kind: 'manual', status: 'succeeded', startedAt: now(), finishedAt: now(),
        report: [...agendaItems.values()].filter((item) => !item.done).map((item) => '• ' + item.title).join('\n') || '暂无待处理日程。' };
      briefings.unshift(run);
      return briefingSnapshot(id);
    }
    return cycles.route(path, method, body, url);
  };
}

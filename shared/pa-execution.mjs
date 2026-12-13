import {
  calendarData,
  solveDay,
  wallTime,
  minutes,
  timeRequest,
  tomorrow,
  nextStart,
} from './pa-day-planner.mjs';
import { focusMinutes, focusNotes } from './pa-focus-time.mjs';

// A retry may refer to a relative phrase uttered days ago. Bind the new
// preview to the date the user actually saw in the account's calendar.
export function bindPlanDate(request, input, local, zone) {
  const { anchor } = input;
  if (!anchor) return request;
  if (
    input.parentId ||
    zone !== anchor.zone ||
    !(
      anchor.date === tomorrow(local.date) ||
      (anchor.date === local.date && nextStart(local) < request.end)
    )
  )
    throw new RangeError('日期或时区已变化，请重新读取原方案。');
  return { ...request, date: anchor.date };
}

export function planAtTime(run, local, zone, firstStart) {
  const receipt = run.status === 'confirmed' && run.request.focus;
  if (!receipt && !['ready', 'stale', 'partial', 'interrupted'].includes(run.status)) return run;
  const calendar = {
    today: local.date,
    tomorrow: tomorrow(local.date),
    zone,
    todayOpen: nextStart(local) < run.request.end,
  };
  if (receipt) return { ...run, calendar };
  const sameDay = run.request.date === local.date;
  let staleReason;
  if (run.zone !== zone) staleReason = 'zone';
  else if (run.request.date < local.date) staleReason = 'past';
  else if (sameDay && minutes(local.time) >= run.request.end) staleReason = 'ended';
  else if (sameDay && firstStart && firstStart <= local.time.slice(0, 5)) staleReason = 'started';
  return staleReason ? { ...run, calendar, status: 'stale', staleReason } : { ...run, calendar };
}

// Positions refer to the original selection, even when titles and durations
// match. Older receipts contain only event IDs, so never guess their remainder.
export function remainingMaterials(run) {
  const { request, receipt } = run;
  if (!request.focus || !receipt?.positions || receipt.continuedBy) return [];
  return request.focus
    .map((item, index) => ({ ...item, position: request.positions?.[index] ?? index + 1 }))
    .filter((item) => !receipt.positions.includes(item.position));
}

export function carryRequest(input, source, started) {
  const remaining = remainingMaterials(source);
  if (source.status !== 'confirmed' || !remaining.length)
    throw new RangeError('请重新读取原回执，核对已加入日程的事项。');
  const { start, end } = source.request;
  const goal =
    (input.anchor.date === started.date ? '今天' : '明天') +
    ' ' +
    wallTime(start) +
    '–' +
    wallTime(end) +
    '，续排 ' +
    remaining.length +
    ' 项暂缓资料';
  const focus = remaining.map(({ title, cost }) => ({ title, cost }));
  const request = planningRequest({ ...input, goal, focus }, started);
  return { goal, request: { ...request, positions: remaining.map((item) => item.position) } };
}

export function bookedSummary(request, plan, events) {
  return {
    used: plan.used,
    // The original date already belongs to the immutable plan request.
    // Never persist observed titles, notes or a second copy of the event.
    starts: Object.fromEntries(events.map(({ id, time }) => [id, time])),
    ...(request.focus ? { positions: plan.slots.map((s) => Number(s.id)) } : {}),
  };
}

export function currentReceipt(run, agenda) {
  const { starts, ...receipt } = run.receipt;
  return {
    ...receipt,
    items: receipt.ids.map((id) => {
      const item = agenda.get(id);
      const time = starts?.[id];
      const original = time ? { original: { date: run.request.date, time } } : {};
      return item
        ? {
            id,
            createdAt: item.createdAt,
            title: item.title,
            date: item.date,
            time: item.time,
            revision: item.revision,
            focusMinutes: focusMinutes(item),
            ...original,
          }
        : { id, archived: true, ...original };
    }),
  };
}

// A sibling can cover a different date and still spend the same remainder.
// Project it as settled even when its own calendar is unchanged.
export function carryState(out, source) {
  if (!out.carryFrom || out.status === 'cancelled') return out;
  if (!source)
    return {
      ...out,
      carryExpired: true,
      ...(out.status === 'confirmed' ? {} : { status: 'stale' }),
    };
  if (out.status === 'confirmed') return out;
  const continuedBy = source.receipt?.continuedBy;
  return continuedBy ? { ...out, status: 'stale', continuedBy } : out;
}

// Titles are the user's editable labels. Never parse dates/effort from them or
// send them through ranking. A budget adjustment inherits the exact selection.
export function planningRequest(input, started, parent) {
  const { focus, budget } = input;
  if (focus === undefined)
    return parent
      ? { ...parent.request, budget }
      : timeRequest(input.goal, started, undefined, { budget });
  if (
    input.mode === 'model' ||
    input.parentId ||
    !Array.isArray(focus) ||
    !focus.length ||
    focus.length > 3 ||
    !focus.every(
      (item) =>
        item &&
        Object.keys(item).length === 2 &&
        typeof item.title === 'string' &&
        item.title.trim() === item.title &&
        item.title.length > 0 &&
        item.title.length <= 80 &&
        !/\p{Cc}|\p{Zl}|\p{Zp}/u.test(item.title) &&
        Number.isInteger(item.cost) &&
        item.cost >= 5 &&
        item.cost <= 120,
    )
  )
    throw new RangeError('请选择 1 至 3 条资料，每条填写单行标题和 5 至 120 分钟的时长。');
  return {
    ...timeRequest(input.goal, started, undefined, {
      budget: budget ?? focus.reduce((sum, item) => sum + item.cost, 0),
    }),
    focus,
  };
}

// The tool language describes reads and ordering only. Calendar writes require
// a separate confirmation bound to the entire reviewed plan.
export const sourceLabels = Object.freeze({
  agenda: '日程与待办',
  task: '待我确认',
  briefing: '简报',
  radar: '关注雷达',
  cycle: '周期记录',
  memory: '回忆标题',
});
const descriptors = {
  task: [8, 55, '核对'],
  briefing: [10, 12, '阅读'],
  radar: [10, 10, '查看'],
  cycle: [10, 9, '回顾'],
  memory: [5, 8, '回顾'],
};
export function allowedReads(goal) {
  const names = ['agenda', 'task', 'briefing', 'radar'];
  if (/周期|计划执行|cycle/i.test(goal)) names.push('cycle');
  if (/回忆|记忆|memor(y|ies)/i.test(goal)) names.push('memory');
  return names;
}

// Only expose the minimal public identity of non-calendar records. An
// outstanding approval is always a request to review, never to approve it.
export function summarizeSource(kind, entries, date, focusOnly = false) {
  if (kind === 'agenda')
    return calendarData(focusOnly ? entries.filter((e) => e.kind === 'event') : entries, date);
  const [cost, priority, verb] = descriptors[kind];
  return entries.map(({ sourceRef, title, reason, occurredAt }) => ({
    kind,
    id: sourceRef.id,
    title: verb + ' · ' + title,
    reason,
    occurredAt,
    cost,
    priority,
    estimated: true,
    deadline: null,
  }));
}

export function referenceKey(row) {
  return row.kind + '#' + row.id;
}

export function candidates(sources, request) {
  if (request?.focus)
    return request.focus.map(({ title, cost }, index) => ({
      kind: 'focus',
      id: String(request.positions?.[index] ?? index + 1),
      title,
      cost,
      estimated: false,
      priority: 30 - index,
      deadline: null,
      reason: '选自对话资料',
    }));
  return Object.keys(sourceLabels).flatMap((k) =>
    k === 'agenda' ? (sources.agenda?.tasks ?? []) : (sources[k] ?? []),
  );
}

export function planWithEvidence(request, local, sources, ranking = []) {
  const items = candidates(sources, request);
  if (!sources.agenda)
    return {
      unplaced: items.slice(0, 12),
      slots: [],
      deferred: [],
      blocked: [],
      allDay: [],
      used: 0,
      remaining: request.budget,
      unexamined: Math.max(0, items.length - 12),
      elapsed: false,
    };
  return {
    ...solveDay(
      request,
      local,
      request.focus ? { ...sources.agenda, tasks: [] } : sources.agenda,
      items.filter((t) => t.kind !== 'agenda'),
      ranking,
    ),
    unplaced: [],
  };
}

export function changesBetween(original, current) {
  const before = new Set(original.slots.map(referenceKey));
  const after = new Set(current.slots.map(referenceKey));
  return {
    saved: original.used - current.used,
    kept: current.slots.filter((t) => before.has(referenceKey(t))),
    added: current.slots.filter((t) => !before.has(referenceKey(t))),
    removed: original.slots.filter((t) => !after.has(referenceKey(t))),
  };
}

export function calendarBatch(request, local, plan, newId) {
  if (!plan.slots.length) throw new RangeError('没有可以加入的时段。');
  return plan.slots.map((slot, index) => {
    if (index > 0 && plan.slots[index - 1].end > slot.start)
      throw new RangeError('建议时段相互重叠，请重新规划。');
    return focusEvent(request, local, plan, slot, newId());
  });
}

function focusEvent(request, local, plan, slot, eventId) {
  if (plan.allDay.length) throw new RangeError('还有未标明时间的日程，请先在日历中核对。');
  if (
    request.date < local.date ||
    (request.date === local.date && slot.start <= local.time.slice(0, 5))
  )
    throw new RangeError('这个时段已经开始，请重新规划。');
  if (
    minutes(slot.end) - minutes(slot.start) !== slot.cost ||
    plan.blocked.some((b) => slot.start < b.end && slot.end > b.start)
  )
    throw new RangeError('时段与当前日程冲突，请重新规划。');
  const title = Array.from('专注 · ' + slot.title);
  while (title.join('').length > 160) title.pop();
  return {
    id: eventId,
    kind: 'event',
    title: title.join(''),
    date: request.date,
    time: slot.start,
    notes: focusNotes(slot.cost),
  };
}

import { calendarData, solveDay, minutes } from './pa-day-planner.mjs';

// The tool language describes reads and ordering only. Neither model text nor
// client-provided dates, owners or write payloads can become an agenda command.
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
export function summarizeSource(kind, entries, date) {
  if (kind === 'agenda') return calendarData(entries, date);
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

export function candidates(sources) {
  return Object.keys(sourceLabels).flatMap((k) =>
    k === 'agenda' ? (sources.agenda?.tasks ?? []) : (sources[k] ?? []),
  );
}

export function planWithEvidence(request, local, sources, ranking = []) {
  const items = candidates(sources);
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
      sources.agenda,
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
    notes: '星屿专注时段 · ' + slot.cost + ' 分钟\n到 ' + slot.end + ' 结束。原事项仍需自行处理。',
  };
}

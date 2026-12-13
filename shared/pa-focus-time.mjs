// PA calendar events store a duration on the first line, never a second clock.
// Honor the same marker in planning, the editor, the receipt and calendar exports.
const header = /^星屿专注时段 · (\d{1,3}) 分钟(?:\r?\n|$)/u;
const reminder = '原事项仍需自行处理。';
const generated =
  /^(星屿专注时段 · \d{1,3} 分钟\r?\n)(?:到 ((?:[01]\d|2[0-3]):[0-5]\d) 结束。)?原事项仍需自行处理。(\r?\n|$)/u;

export function focusMinutes(item) {
  if (item.kind !== 'event' || typeof item.notes !== 'string') return;
  return Number(header.exec(item.notes)?.[1]) || undefined;
}

export function focusNotes(cost) {
  return '星屿专注时段 · ' + cost + ' 分钟\n' + reminder;
}

// Match the entire original machine prefix, preserving any appended memo verbatim.
// A hand-written mention of an end time is never sufficient to remove it.
export function focusMemo(item) {
  if (!focusMinutes(item)) return;
  const match = generated.exec(item.notes);
  if (!match) return;
  const [, first, oldEnd, lineBreak] = match;
  const body = item.notes.slice(match[0].length);
  return {
    body,
    oldEnd,
    withoutEnd: first + reminder + lineBreak + body,
    withBody: (text) => (lineBreak ? match[0] : match[0] + (text ? '\n' : '')) + text,
  };
}

export function displayNotes(item) {
  return focusMemo(item)?.withoutEnd ?? item.notes;
}

export function focusRange(start, duration, { compact = false } = {}) {
  if (!Number.isInteger(duration) || duration < 1 || duration > 999) return;
  const suffix = compact ? '' : ' · ' + duration + ' 分钟';
  if (!start) return '未定时' + suffix;
  const [hour, minute] = start.split(':').map(Number);
  const total = hour * 60 + minute + duration;
  const hh = String(Math.floor(total / 60) % 24).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return start + '–' + (total >= 1440 ? '次日 ' : '') + hh + ':' + mm + suffix;
}

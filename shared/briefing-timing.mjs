const day = 86_400_000;
const formatters = new Map();

function formatter(timezone) {
  if (!formatters.has(timezone)) {
    const value = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    if (formatters.size >= 600) formatters.clear();
    formatters.set(timezone, value);
  }
  return formatters.get(timezone);
}

export function isBriefingTimezone(timezone) {
  if (!/^(?:UTC|GMT|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/.test(timezone)) return false;
  try {
    formatter(timezone);
    return true;
  } catch {
    return false;
  }
}

export function briefingLocalParts(timestamp, timezone) {
  const { year, month, day: date, hour, minute, second } =
    Object.fromEntries(formatter(timezone).formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return { date: `${year}-${month}-${date}`, time: `${hour}:${minute}:${second}` };
}

function localStamp(timestamp, timezone) {
  const { date, time } = briefingLocalParts(timestamp, timezone);
  return Date.parse(`${date}T${time}Z`);
}

export function briefingWallTime(date, time, timezone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const samples = [wall - 2 * day, wall, wall + 2 * day];
  const candidates = [...new Set(samples.map(sample => wall + sample - localStamp(sample, timezone)))];
  // Repeated times use the first occurrence. Skipped times retain their offset into the gap.
  return candidates.map(at => ({ at, local: localStamp(at, timezone) }))
    .filter(({ local }) => local >= wall)
    .sort((a, b) => a.local - b.local || a.at - b.at)[0].at;
}

export function briefingOccurrence(schedule, anchor, direction) {
  const local = briefingLocalParts(anchor, schedule.timezone).date;
  for (let i = 0; i <= 8; i++) {
    const date = new Date(Date.parse(`${local}T00:00:00Z`) + i * direction * day).toISOString().slice(0, 10);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
    if (schedule.cadence === 'weekly' && schedule.weekday !== weekday) continue;
    const at = briefingWallTime(date, schedule.time, schedule.timezone);
    if (direction > 0 ? at > anchor : at <= anchor) return { date, at };
  }
  throw new Error('Could not resolve next briefing occurrence');
}

import {
  briefingOccurrence,
  briefingLocalParts,
  isBriefingTimezone,
  briefingWallTime,
} from './briefing-timing.mjs';
export { isBriefingTimezone };
// DST: a missing wall time moves forward by the gap; a repeated time runs on
// its first occurrence only. Slot identity is the local calendar date.
export function cycleOccurrence(schedule, anchor, direction) {
  if (schedule.cadence !== 'once') return briefingOccurrence(schedule, anchor, direction);
  const at = briefingWallTime(schedule.date, schedule.time, schedule.timezone);
  return (direction > 0 ? at > anchor : at <= anchor) ? { date: schedule.date, at } : null;
}
export const cycleSlot = (schedule, occurrence) => `${schedule.cadence}:${occurrence.date}`;
export const cycleLocalDate = briefingLocalParts;

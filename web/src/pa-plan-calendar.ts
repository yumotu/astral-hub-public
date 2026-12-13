import type { CalendarEntry } from './agenda-calendar-export';
import type { AgendaDrafts } from './agenda-draft';
import type { Run } from './pa-planning';
import { validReceipt, type Booking } from './pa-booking.ts';

type ExportItem = CalendarEntry & { position: number; original?: Booking['original'] };
const mismatch = () => new Error('回执与当前方案不一致，请返回核对日程。');

// Only the server's projection can attest to an archive. Bind the batch to
// the original receipt IDs, not to all events on a particular date.
export function calendarSnapshot(expected: Run, current: Run, drafts: AgendaDrafts) {
  const base = expected.receipt;
  const receipt = current?.receipt;
  if (
    !base ||
    !receipt ||
    current.id !== expected.id ||
    expected.status !== 'confirmed' ||
    current.status !== 'confirmed' ||
    !Number.isSafeInteger(current.revision) ||
    current.revision < expected.revision ||
    current.request?.date !== expected.request.date ||
    !validReceipt(receipt, expected.request.date) ||
    JSON.stringify(receipt.ids) !== JSON.stringify(base.ids) ||
    JSON.stringify(receipt.positions) !== JSON.stringify(base.positions)
  )
    throw mismatch();
  const events: ExportItem[] = [];
  const archived: number[] = [];
  receipt.items.forEach((entry, index) => {
    const previous = base.items[index];
    const position = receipt.positions?.[index] ?? index + 1;
    const { id, createdAt, date, time, title, focusMinutes, revision, original } = entry;
    if (!previous || JSON.stringify(original) !== JSON.stringify(previous.original))
      throw mismatch();
    if (drafts.isWriting(id) || drafts.entries.get(id)?.pending)
      throw new Error('第 ' + position + ' 项的保存结果待核对，请先核对日程。');
    if (drafts.entries.has(id))
      throw new Error('第 ' + position + ' 项有本机草稿，请先保存或放弃草稿。');
    if (entry.archived === true) {
      archived.push(position);
      return;
    }
    if (
      entry.archived !== undefined ||
      previous.archived ||
      !createdAt ||
      !Number.isFinite(Date.parse(createdAt)) ||
      (previous.createdAt !== undefined && createdAt !== previous.createdAt) ||
      !revision ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      revision < (previous.revision ?? 1) ||
      !date ||
      !title ||
      time === undefined ||
      (revision === previous.revision &&
        (date !== previous.date ||
          title !== previous.title ||
          time !== previous.time ||
          focusMinutes !== previous.focusMinutes))
    )
      throw mismatch();
    events.push({ id, createdAt, date, time, title, focusMinutes, revision, position, original });
  });
  return { events, archived, skipped: archived.length };
}

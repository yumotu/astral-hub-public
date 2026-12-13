export type Booking = {
  id: string;
  createdAt?: string;
  original?: { date: string; time: string };
  title?: string;
  date?: string;
  time?: string | null;
  focusMinutes?: number;
  revision?: number;
  archived?: true;
};
export type PlanReceipt = {
  positions?: number[];
  continuedBy?: string;
  ids: string[];
  items: Booking[];
};

const date = (s: unknown) =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const time = (s: unknown) => typeof s === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);

// Positions refer to the user's ordering, not the current order in the calendar.
// Reject partial or misaligned replies before wiring any event buttons.
export function validReceipt(receipt: PlanReceipt | undefined, day: string) {
  if (!receipt) return false;
  const { ids, items, positions } = receipt;
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= 12 &&
    new Set(ids).size === ids.length &&
    Array.isArray(items) &&
    items.length === ids.length &&
    (!positions ||
      (Array.isArray(positions) &&
        positions.length === ids.length &&
        new Set(positions).size === ids.length &&
        positions.every((p) => Number.isInteger(p) && p > 0))) &&
    items.every(
      (item, index) =>
        item &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        item.id === ids[index] &&
        (item.focusMinutes === undefined ||
          (Number.isInteger(item.focusMinutes) &&
            item.focusMinutes > 0 &&
            item.focusMinutes <= 999)) &&
        (item.original === undefined ||
          (item.original?.date === day && date(day) && time(item.original.time))) &&
        (item.archived === true ||
          (typeof item.title === 'string' &&
            !!item.title.trim() &&
            date(item.date) &&
            (item.time === null || time(item.time)))),
    )
  );
}

export type Live = { id: string; date?: string | null; time?: string | null; revision?: number };
export function bookingNote(booking: Booking, current: Live = booking) {
  if (booking.id !== current.id) return '';
  const original = booking.original;
  if (!original) return '原时刻未记录';
  if (current === booking && booking.archived) return { label: '', original };
  if (current.time === null) return { label: '已撤去定时', original };
  if (current.date !== original.date || current.time !== original.time)
    return { label: '已改期', original };
  return (current.revision ?? 1) > 1 ? '已编辑 · 时间未变' : '';
}

// A missing list entry may be a partial read. Only the run can attest to archive.
export function needsReceiptCheck(
  receipt: PlanReceipt,
  list: readonly (Live & { title: string })[],
) {
  const live = new Map(list.map((item) => [item.id, item]));
  return receipt.items.some((previous) => {
    const item = live.get(previous.id);
    if (!item) return !previous.archived;
    return (
      previous.archived ||
      item.title !== previous.title ||
      item.date !== previous.date ||
      item.time !== previous.time ||
      (item.revision ?? 0) > (previous.revision ?? 0)
    );
  });
}

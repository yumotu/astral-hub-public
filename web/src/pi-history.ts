import type { PiTurn } from './types';
import type { OutboxRow } from './message-outbox';

// Only pass a fresh server page here. Display history can include stale cached
// turns, optimistic client entries and completed tasks from another refresh.
export function piPageReceipts(
  rows: readonly OutboxRow[],
  conversationId: string,
  page: { turns: { id: string }[]; conversation?: { id: string } | null },
) {
  if (!rows.length || (page.conversation && page.conversation.id !== conversationId)) return [];
  const ids = new Set(page.turns.map((turn) => turn.id));
  return rows
    .filter(({ payload }) => payload.conversationId === conversationId && ids.has(payload.id))
    .map(({ payload }) => payload.id);
}

export type PiHistory = {
  turns: PiTurn[];
  // undefined means display-only cache. Only a short server page proves the end.
  before?: number | null;
  newest?: number;
};

// The server returns at most 50 rows in ascending order. Sequence numbers
// are global: a gap between two numbers need not be a gap in this conversation.
export function mergePiHistory(
  current: PiHistory,
  page: PiTurn[],
  requestedBefore?: number,
): PiHistory {
  if (requestedBefore !== undefined && requestedBefore !== current.before) return current;
  const first = page[0]?.seq;
  const last = page.at(-1)?.seq;
  if (requestedBefore !== undefined && last !== undefined && last >= requestedBefore)
    return current;
  if (
    requestedBefore === undefined &&
    current.newest !== undefined &&
    last !== undefined &&
    last < current.newest
  )
    return current;

  const byId = new Map(current.turns.map((turn) => [turn.id, turn]));
  for (const turn of page) byId.set(turn.id, turn);
  const turns = [...byId.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const next = page.length < 50 ? null : first;
  if (requestedBefore !== undefined) return { ...current, turns, before: next };

  // An overlapping head refresh extends a previously verified window. A
  // disconnected head must be walked back from its own first row, even if
  // older cached rows or 100 completed task snapshots already appear in the UI.
  const overlaps = current.newest !== undefined && first !== undefined && first <= current.newest;
  return {
    turns,
    newest: last,
    before: overlaps && current.before !== undefined && next !== null ? current.before : next,
  };
}

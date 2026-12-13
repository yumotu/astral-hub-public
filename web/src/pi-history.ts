import type { PiTurn } from './types';
import type { OutboxRow } from './message-outbox';

type HistoryPage = {
  turns: { id: string; conversationId?: string }[];
  conversation?: { id: string } | null;
};

export function validHistoryResponse(path: string, response: unknown) {
  const match = /^\/pi\/conversations\/([^/?]+)(?:\?.*)?$/.exec(path);
  return !match || piHistoryMatches(decodeURIComponent(match[1]), response as HistoryPage);
}

// Most server turns have no conversationId; the enclosing request scopes them.
// An explicit mismatch invalidates the whole page, including its cursor.
export function piHistoryMatches(id: string, page: HistoryPage) {
  if (
    !id ||
    !Array.isArray(page?.turns) ||
    (page.conversation != null && page.conversation.id !== id)
  )
    return false;
  const seen = new Set<string>();
  for (const turn of page.turns) {
    if (
      typeof turn?.id !== 'string' ||
      !turn.id ||
      seen.has(turn.id) ||
      (turn.conversationId !== undefined && turn.conversationId !== id)
    )
      return false;
    seen.add(turn.id);
  }
  return true;
}

// Only pass a fresh server page here. Display history can include stale cached
// turns, optimistic client entries and completed tasks from another refresh.
export function piPageReceipts(
  rows: readonly OutboxRow[],
  conversationId: string,
  page: HistoryPage,
) {
  if (!rows.length || !piHistoryMatches(conversationId, page)) return [];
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

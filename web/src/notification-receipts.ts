import type { AppNotification } from './notifications';

export type Inbox = {
  notifications: AppNotification[];
  unread: number;
  cursor: number;
  unreadBefore?: number;
  nextUnreadBefore?: number | null;
};

export function earlierUnread(inbox: Inbox) {
  if (inbox.unreadBefore) return inbox.nextUnreadBefore ?? null;
  const visible = inbox.notifications.filter((n) => !n.readAt).length;
  return inbox.unread > visible ? (inbox.notifications.at(-1)?.seq ?? null) : null;
}

// Earlier servers ignore unknown query parameters and send the most recent page again.
export function matchesUnreadPage(inbox: Inbox, before: number) {
  if (
    inbox.unreadBefore !== before ||
    !Array.isArray(inbox.notifications) ||
    inbox.notifications.length > 50
  )
    return false;
  let last = before;
  for (const n of inbox.notifications) {
    if (!Number.isSafeInteger(n.seq) || n.seq < 1 || n.seq >= last || n.readAt) return false;
    last = n.seq;
  }
  return (
    inbox.nextUnreadBefore === null ||
    (inbox.notifications.length === 50 && inbox.nextUnreadBefore === last)
  );
}

export function acknowledgeOne(current: Inbox, id: string, at: string): Inbox {
  if (!current.notifications.some((n) => n.id === id && !n.readAt)) return current;
  return {
    ...current,
    notifications: current.notifications.map((n) => (n.id === id ? { ...n, readAt: at } : n)),
    unread: Math.max(0, current.unread - 1),
  };
}

// The API returns the newest 50 items but counts unread across the entire inbox.
// A newer read may already include items that arrived after the user pressed “全部已读”.
export function acknowledgeThrough(
  current: Inbox,
  through: number,
  receipt: Partial<Inbox>,
  at: string,
): Inbox {
  const base =
    Array.isArray(receipt.notifications) &&
    Number.isSafeInteger(receipt.cursor) &&
    receipt.cursor! >= current.cursor &&
    Number.isSafeInteger(receipt.unread) &&
    receipt.unread! >= 0
      ? (receipt as Inbox)
      : current;
  const knownRead = new Map(current.notifications.map((n) => [n.id, n.readAt]));
  let changed = 0;
  const notifications = base.notifications.map((n) => {
    if (n.readAt) return n;
    const readAt = knownRead.get(n.id) || (n.seq <= through ? at : null);
    if (!readAt) return n;
    changed++;
    return { ...n, readAt };
  });
  // When the visible window straddles the cutoff, all newer unread items are visible.
  const unread =
    base.cursor <= through
      ? 0
      : notifications.some((n) => n.seq <= through)
        ? notifications.filter((n) => !n.readAt).length
        : Math.max(0, base.unread - changed);
  return { notifications, cursor: base.cursor, unread };
}

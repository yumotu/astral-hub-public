import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { UnifiedConversation } from './UnifiedConversations';
import type { OutboxRow } from './message-outbox';
import { mergePaTurns, type PaRoom, type PaTurn, type personalChats } from './pa-chat';

type Client = ReturnType<typeof personalChats>;
export type ChatEntry = UnifiedConversation | ReturnType<typeof personalEntry>;
export function roomAccess(item: ChatEntry) {
  if (item.active.runtime.backend === 'pa') return '星屿对话';
  return item.active.origin === 'server' && item.active.runtime.backend === 'pi'
    ? '旧对话 · 只读'
    : '需打开完整对话';
}
// Prefix local selection and draft keys only. Wire ids are scoped to a
// transport, so the same UUID in an old workspace is not the same room.
export const personalKey = (id: string) => 'pa:' + id;
export function personalEntry(item: PaRoom) {
  return {
    id: personalKey(item.id),
    title: item.title,
    active: {
      origin: 'server' as const,
      nativeId: item.id,
      runtime: { backend: 'pa' as const, projectId: null },
    },
  };
}
const pending = (task: PaTurn) => task.status === 'queued' || task.status === 'running';

// Page reads and live updates are independent. A delayed page cannot downgrade
// a confirmed answer, nor can the task feed advance the page cursor.
export function usePaLive(
  client: Client,
  id: string | undefined,
  history: readonly PaTurn[],
  rows: readonly OutboxRow[],
) {
  const [events, setEvents] = useState<PaTurn[]>([]);
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);
  const [visible, setVisible] = useState(() => !document.hidden);
  useLayoutEffect(() => {
    setEvents([]);
    setOffline(false);
  }, [client, id]);
  useEffect(() => {
    if (!id) return;
    const update = () => setVisible(!document.hidden);
    const resume = () => setRetry((v) => v + 1);
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('online', resume);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('online', resume);
    };
  }, [id]);
  const feed = useMemo(
    () =>
      id
        ? mergePaTurns(
            history,
            events.filter((t) => t.conversationId === id),
            id,
          )
        : [],
    [history, events, id],
  );
  const watch = new Map<string, number>();
  for (const entry of rows)
    if (entry.payload.conversationId === id && entry.status === 'accepted')
      watch.set(entry.payload.id, 0);
  for (const task of feed) {
    if (pending(task)) watch.set(task.id, task.revision);
    else watch.delete(task.id);
  }
  const targets = JSON.stringify([...watch.keys()].sort());
  useEffect(() => {
    if (!id || !visible) return;
    const room = id;
    const control = new AbortController();
    const { signal } = control;
    const timers = new Set<number>();
    setOffline(false);
    const failed = new Set<string>();
    async function poll(key: string, revision: number) {
      try {
        const { task } = await client.lookup(key, room, revision, signal);
        if (signal.aborted) return;
        if (task.revision < revision) throw Error();
        setEvents((old) =>
          mergePaTurns(
            old.filter((t) => t.conversationId === room),
            [task],
            room,
          ),
        );
        if (failed.delete(key)) setOffline(!!failed.size);
        if (!pending(task)) return;
        later(key, task.revision, task.revision === revision ? 550 : 135);
      } catch {
        if (signal.aborted) return;
        if (failed.has(key)) {
          setOffline(true);
          return;
        }
        failed.add(key);
        later(key, revision, 900);
      }
    }
    function later(key: string, revision: number, delay: number) {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        void poll(key, revision);
      }, delay);
      timers.add(timer);
    }
    for (const [key, revision] of watch) void poll(key, revision);
    return () => {
      control.abort();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [id, client, targets, retry, visible]);
  return {
    feed,
    offline,
    reconnect: () => setRetry((v) => v + 1),
    stop: async (task: PaTurn, signal?: AbortSignal) => {
      if (task.conversationId !== id) return;
      const result = await client.stop(task, signal);
      if (!signal?.aborted)
        setEvents((old) =>
          mergePaTurns(
            old.filter((t) => t.conversationId === id),
            [result],
            id,
          ),
        );
    },
  };
}

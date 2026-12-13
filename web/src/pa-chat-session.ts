import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { archiveReceipt, archiveRows } from './pa-archive';
import { samePaSubmission } from '../../shared/message-outbox.mjs';
import type { PaRequest } from './PersonalAgentPage';
import type { PiTask } from './pi-tasks';
import type { UnifiedConversation } from './UnifiedConversations';
import type { OutboxRow } from './message-outbox';
import { mergePaTurns, type PaRoom, type PaTurn, type personalChats } from './pa-chat';

type Client = ReturnType<typeof personalChats>;

export function useArchivedOutbox(
  server: string,
  owner: string,
  room: string | undefined,
  request: PaRequest,
) {
  const snapshot = useMemo(
    () =>
      archiveRows(
        {
          getItem: (key) => sessionStorage.getItem(key),
        },
        server,
        owner,
        room,
      ),
    [server, owner, room],
  );
  const [entries, setEntries] = useState({ snapshot, rows: snapshot });
  const active = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => {
    const pending = active.current;
    setEntries({ snapshot, rows: snapshot });
    return () => {
      pending.forEach((controller) => controller.abort());
      pending.clear();
    };
  }, [snapshot]);
  const rows = entries.snapshot === snapshot ? entries.rows : snapshot;
  async function lookup(row: OutboxRow) {
    const id = row.payload.id;
    if (!rows.includes(row) || row.status !== 'unknown' || active.current.has(id)) return;
    const controller = new AbortController();
    active.current.set(id, controller);
    const replace = (value: OutboxRow) => {
      if (!controller.signal.aborted)
        setEntries((prev) =>
          prev.snapshot !== snapshot
            ? prev
            : {
                snapshot,
                rows: prev.rows.map((entry) => (entry.payload.id === id ? value : entry)),
              },
        );
    };
    replace({ ...row, error: '正在核对旧消息…' });
    try {
      const response = await request<{ task?: PiTask }>(
        '/pi/tasks/' + id,
        undefined,
        'GET',
        controller.signal,
      );
      replace(archiveReceipt(row, response?.task));
    } catch (error) {
      replace({
        ...row,
        error:
          (error as { status?: number })?.status === 404
            ? '暂未查到记录，可稍后再核对。'
            : '核对失败，请稍后重试。',
      });
    } finally {
      if (active.current.get(id) === controller) active.current.delete(id);
    }
  }
  return { rows, lookup };
}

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
  const { feed, conflict } = useMemo(() => {
    if (!id) return { feed: [], conflict: false };
    try {
      return {
        feed: mergePaTurns(
          history,
          events.filter((t) => t.conversationId === id),
          id,
        ),
        conflict: false,
      };
    } catch {
      // A delayed stream must not take down the conversation or overwrite a
      // valid history page. Keep the page readable until an explicit refresh.
      return { feed: history, conflict: true };
    }
  }, [history, events, id]);
  const watch = new Map<string, { revision: number; source: PaTurn }>();
  for (const entry of rows)
    if (entry.payload.conversationId === id && entry.status === 'accepted' && entry.receipt?.task)
      watch.set(entry.payload.id, { revision: 0, source: entry.receipt.task as PaTurn });
  for (const task of feed) {
    if (pending(task)) watch.set(task.id, { revision: task.revision, source: task });
    else watch.delete(task.id);
  }
  const targets = JSON.stringify([...watch.keys()].sort());
  useEffect(() => {
    if (!id || !visible || conflict) return;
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
        const source = watch.get(key)?.source;
        if (
          !source ||
          task.revision < Math.max(revision, source.revision) ||
          task.seq !== source.seq ||
          !samePaSubmission(source, task)
        )
          throw Error();
        setEvents((old) => replaceEvent(old, task));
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
    for (const [key, { revision }] of watch) void poll(key, revision);
    return () => {
      control.abort();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [id, client, targets, retry, visible, conflict]);
  return {
    feed,
    offline: offline || conflict,
    reconnect: () => {
      if (conflict) setEvents([]);
      setRetry((v) => v + 1);
    },
    stop: async (task: PaTurn, signal?: AbortSignal) => {
      if (task.conversationId !== id) return;
      const result = await client.stop(task, signal);
      if (!signal?.aborted) setEvents((old) => replaceEvent(old, result));
    },
  };
}

function replaceEvent(events: PaTurn[], task: PaTurn) {
  const previous = events.find((entry) => entry.id === task.id);
  if (previous && (!pending(previous) || previous.revision > task.revision)) return events;
  return [...events.filter((entry) => entry.id !== task.id), task];
}

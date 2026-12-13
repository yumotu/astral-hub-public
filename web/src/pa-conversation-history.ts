import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PaRequest } from './PersonalAgentPage';
import type { PiTurn } from './types';
import { mergePiHistory, type PiHistory } from './pi-history';
import { findPinnedPages } from './pa-materials';
import { readChatPosition, restoreChatPosition, type ChatPosition } from './chat-reading-position';

import { mergePaPage, type personalChats, type PaTurn } from './pa-chat';
import type { OutboxRow } from './message-outbox';
type RecordPage = PiHistory & { tasks?: PaTurn[] };
const emptyTasks: PaTurn[] = [];
type WindowState = { id: string; page: RecordPage; loading: boolean; failed: boolean };

// Only server pages advance the cursor. The task list can overlap them and
// may also contain much older turns from this conversation.
export function usePaConversationHistory(
  id: string | undefined,
  request: PaRequest,
  viewport: RefObject<HTMLDivElement | null>,
  pinned: { current: boolean },
  native?: ReturnType<typeof personalChats>,
  snapshot?: () => readonly OutboxRow[],
) {
  const [state, setState] = useState<WindowState>();
  const active = useRef<AbortController | null>(null);
  const anchor = useRef<ChatPosition | null>(null);
  const key = native ? 'pa:' + id : id;
  const current = state?.id === key ? state : undefined;

  async function read(page: RecordPage, stop?: AbortSignal) {
    if (!key || !id || active.current || stop?.aborted || page.before === null) return;
    const before = page.before;
    const controller = new AbortController();
    active.current = controller;
    const cancel = () => {
      if (active.current !== controller) return;
      controller.abort();
      active.current = null;
      setState({ id: key, page, loading: false, failed: false });
    };
    stop?.addEventListener('abort', cancel, { once: true });
    setState({ id: key, page, loading: true, failed: false });
    try {
      let next: RecordPage;
      if (native) {
        const result = await native.page(id, before, controller.signal);
        if (controller.signal.aborted) return;
        const tasks = mergePaPage(page.tasks ?? [], result.tasks, id, snapshot?.() ?? []);
        next = {
          before: result.before,
          tasks,
          turns: tasks.map(({ id, seq, input, output, createdAt, attachmentFiles }) => ({
            id,
            seq,
            input,
            output,
            createdAt,
            attachments: attachmentFiles,
          })),
        };
      } else {
        const result = await request<{ turns: PiTurn[] }>(
          '/pi/conversations/' +
            encodeURIComponent(id) +
            (before === undefined ? '' : '?before=' + before),
          undefined,
          'GET',
          controller.signal,
        );
        if (controller.signal.aborted) return;
        next = mergePiHistory(page, result.turns, before);
      }
      if (next === page || next.before === undefined) throw new Error('历史页位置未更新');
      if (before !== undefined && viewport.current) {
        // Take the position when the reply arrives, not when the reader clicked.
        anchor.current = readChatPosition(viewport.current);
        if (anchor.current) pinned.current = false;
      }
      setState({ id: key, page: next, loading: false, failed: false });
      return next;
    } catch {
      if (!controller.signal.aborted) setState({ id: key, page, loading: false, failed: true });
    } finally {
      stop?.removeEventListener('abort', cancel);
      if (active.current === controller) active.current = null;
    }
  }

  useLayoutEffect(() => {
    if (id) void read({ turns: [] });
    else setState(undefined);
    return () => {
      active.current?.abort();
      active.current = null;
      anchor.current = null;
    };
  }, [key, native]);

  useLayoutEffect(() => {
    if (anchor.current && viewport.current) restoreChatPosition(viewport.current, anchor.current);
    anchor.current = null;
  }, [current?.page]);

  return {
    turns: current?.page.turns ?? [],
    tasks: current?.page.tasks ?? emptyTasks,
    hasOlder: current?.page.before != null,
    loading: !!current?.loading,
    failed: !!current?.failed,
    firstUnavailable: !!id && current?.page.before === undefined,
    recover: async (
      ids: readonly string[],
      signal: AbortSignal,
      onPage?: (page: number) => void,
    ) => {
      if (!current || active.current) return 'failed' as const;
      return findPinnedPages(current.page, ids, signal, read, onPage);
    },
    load: () => {
      if (current) void read(current.page);
    },
  };
}

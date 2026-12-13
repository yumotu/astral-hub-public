import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PaRequest } from './PersonalAgentPage';
import type { PiTurn } from './types';
import { mergePiHistory, type PiHistory } from './pi-history';
import { findPinnedPages } from './pa-materials';
import { readChatPosition, restoreChatPosition, type ChatPosition } from './chat-reading-position';

type WindowState = { id: string; page: PiHistory; loading: boolean; failed: boolean };

// Only server pages advance the cursor. The task list can overlap them and
// may also contain much older turns from this conversation.
export function usePaConversationHistory(
  id: string | undefined,
  request: PaRequest,
  viewport: RefObject<HTMLDivElement | null>,
  pinned: { current: boolean },
) {
  const [state, setState] = useState<WindowState>();
  const active = useRef<AbortController | null>(null);
  const anchor = useRef<ChatPosition | null>(null);
  const current = state?.id === id ? state : undefined;

  async function read(page: PiHistory, stop?: AbortSignal) {
    if (!id || active.current || stop?.aborted || page.before === null) return;
    const before = page.before;
    const controller = new AbortController();
    active.current = controller;
    const cancel = () => {
      if (active.current !== controller) return;
      controller.abort();
      active.current = null;
      setState({ id, page, loading: false, failed: false });
    };
    stop?.addEventListener('abort', cancel, { once: true });
    setState({ id, page, loading: true, failed: false });
    try {
      const result = await request<{ turns: PiTurn[] }>(
        '/pi/conversations/' +
          encodeURIComponent(id) +
          (before === undefined ? '' : '?before=' + before),
        undefined,
        'GET',
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const next = mergePiHistory(page, result.turns, before);
      if (next === page || next.before === undefined) throw new Error('历史页位置未更新');
      if (before !== undefined && viewport.current) {
        // Take the position when the reply arrives, not when the reader clicked.
        anchor.current = readChatPosition(viewport.current);
        if (anchor.current) pinned.current = false;
      }
      setState({ id, page: next, loading: false, failed: false });
      return next;
    } catch {
      if (!controller.signal.aborted) setState({ id, page, loading: false, failed: true });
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
  }, [id]);

  useLayoutEffect(() => {
    if (anchor.current && viewport.current) restoreChatPosition(viewport.current, anchor.current);
    anchor.current = null;
  }, [current?.page]);

  return {
    turns: current?.page.turns ?? [],
    hasOlder: current?.page.before != null,
    loading: !!current?.loading,
    failed: !!current?.failed,
    firstUnavailable: !!id && current?.page.before === undefined,
    recover: async (ids: readonly string[], signal: AbortSignal) => {
      if (!current || active.current) return 'failed' as const;
      return findPinnedPages(current.page, ids, signal, read);
    },
    load: () => {
      if (current) void read(current.page);
    },
  };
}

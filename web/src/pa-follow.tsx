import { useState, useRef, useLayoutEffect, type RefObject } from 'react';
import { ArrowDown, BookOpen } from 'lucide-react';
import { readChatPosition, restoreChatPosition } from './chat-reading-position';
import { rememberReading, repliesSince, type ReadingMarks } from './pa-reading-ledger';
import type { conversationState } from './pa-agentcore';
import type { usePaConversationHistory } from './pa-conversation-history';

type Options = {
  scope: string;
  room: string | undefined;
  records: ReturnType<typeof usePaConversationHistory>;
  entries: ReturnType<typeof conversationState>['turns'];
  pinned: { current: boolean };
  viewport: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  visiting: boolean;
  marks: ReadingMarks;
};

type View = 'end' | 'reading' | 'earlier' | 'gone';

// The search and activity jump stack owns the viewport until “回到刚才”.
// Only an explicit click on “接着读” may request a previous page.
export function usePaFollow({
  scope,
  room,
  records,
  entries,
  pinned,
  viewport,
  content,
  visiting,
  marks,
}: Options) {
  const [view, setView] = useState<View>('end');
  const restored = useRef(false);
  const seeking = useRef(false);
  const intent = useRef(false);
  const mark = room ? marks.get(room) : undefined;
  const count = view === 'reading' && mark ? repliesSince(mark.frontier, entries) : 0;

  useLayoutEffect(() => {
    restored.current = false;
    seeking.current = false;
    intent.current = false;
    pinned.current = true;
    setView('end');
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [scope]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (
      !room ||
      !box ||
      records.firstUnavailable ||
      visiting ||
      (restored.current && !seeking.current)
    )
      return;
    if (seeking.current && (records.loading || records.failed)) return;
    restored.current = true;
    seeking.current = false;
    if (!mark) return;
    if (!box.querySelector('[data-turn="' + CSS.escape(mark.position.id) + '"]')) {
      intent.current = false;
      pinned.current = true;
      box.scrollTop = box.scrollHeight;
      setView(records.hasOlder ? 'earlier' : 'gone');
      return;
    }
    pinned.current = false;
    setView('reading');
    restoreChatPosition(box, mark.position);
  }, [
    room,
    records.firstUnavailable,
    records.turns,
    records.hasOlder,
    records.loading,
    records.failed,
    visiting,
    scope,
  ]);

  useLayoutEffect(() => {
    const box = viewport.current;
    const messages = content.current;
    if (!box || !messages) return;
    const follow = () => {
      if (pinned.current) box.scrollTop = box.scrollHeight;
    };
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    observer.observe(messages);
    follow();
    const userScroll = () => {
      intent.current = true;
    };
    const key = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
        userScroll();
    };
    box.addEventListener('wheel', userScroll, { passive: true });
    box.addEventListener('touchmove', userScroll, { passive: true });
    box.addEventListener('keydown', key);
    return () => {
      observer.disconnect();
      box.removeEventListener('wheel', userScroll);
      box.removeEventListener('touchmove', userScroll);
      box.removeEventListener('keydown', key);
    };
  }, []);

  function toEnd(focus = true) {
    const box = viewport.current;
    if (room) marks.delete(room);
    seeking.current = false;
    pinned.current = true;
    setView('end');
    if (box) {
      if (focus) box.focus({ preventScroll: true });
      box.scrollTop = box.scrollHeight;
    }
  }

  function onScroll() {
    const box = viewport.current;
    if (!box || visiting) return;
    const near = box.scrollHeight - box.clientHeight - box.scrollTop <= 3;
    if (!room || records.firstUnavailable) {
      pinned.current = near;
      return;
    }
    // Layout changes, including opening the keyboard or the resume row,
    // can dispatch scroll events even before the reader touches the stream.
    // An unloaded mark belongs to the previous page until explicitly resolved.
    if ((view === 'earlier' || view === 'gone') && (!intent.current || seeking.current)) {
      pinned.current = near;
      return;
    }
    if (view === 'earlier' || view === 'gone') marks.delete(room);
    if (near) {
      if (!pinned.current || view !== 'end') toEnd(false);
      return;
    }
    pinned.current = false;
    const position = readChatPosition(box);
    if (!position || seeking.current) return;
    rememberReading(marks, room, position, entries);
    setView('reading');
  }
  const controls = room && !records.firstUnavailable && !visiting && view !== 'end' && (
    <div className="pa-reading-back">
      {view === 'earlier' && (
        <button
          type="button"
          disabled={records.loading}
          title="读取更早一页，找回上次的位置"
          onClick={() => {
            seeking.current = true;
            records.load();
          }}
        >
          <BookOpen size={16} strokeWidth={1.75} aria-hidden />
          {records.loading ? '读取中…' : records.failed ? '重试接着读' : '接着读'}
        </button>
      )}
      {view === 'gone' && <span role="status">原位置不可用</span>}
      <button
        type="button"
        onClick={() => toEnd()}
        className={count ? 'pa-new-replies' : undefined}
      >
        <ArrowDown size={16} strokeWidth={1.75} aria-hidden />
        {count ? count + ' 条新回复' : '回到底部'}
      </button>
    </div>
  );
  return { onScroll, controls, toEnd };
}

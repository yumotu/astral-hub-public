import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, History, Search, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import {
  findPiMessages,
  foldMessageText,
  type PiMessageHit,
  type PiMessageEntry,
} from './pi-message-find';
import './pi-message-find.css';

export type PiMessageTarget = PiMessageHit & { query: string };

export function PiMessageFind({
  entries,
  loading,
  unavailable,
  historyBefore,
  readingOlder,
  readOlder,
  active,
  locate,
}: {
  entries: PiMessageEntry[];
  loading: boolean;
  unavailable: boolean;
  historyBefore: number | null | undefined;
  readingOlder: boolean;
  readOlder: () => void;
  active: PiMessageHit | null;
  locate: (hit: PiMessageTarget | null) => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef(false);
  const open = query !== null;
  function close() {
    restore.current = true;
    setQuery(null);
    locate(null);
  }
  useBackLayer(open, close, 60);
  useLayoutEffect(() => {
    if (open) {
      input.current?.focus({ preventScroll: true });
      return;
    }
    const button = trigger.current;
    if (!restore.current || !button) return;
    restore.current = false;
    if (button.offsetWidth) {
      button.focus({ preventScroll: true });
      return;
    }
    // In a short mobile viewport the normal toolbar is hidden until the IME
    // collapses. Don't steal focus if the user has already moved elsewhere.
    const observer = new ResizeObserver(() => {
      if (!button.offsetWidth) return;
      observer.disconnect();
      if (document.activeElement === document.body) button.focus({ preventScroll: true });
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [open]);

  const needle = query?.trim() || '';
  const hits = findPiMessages(entries, needle);
  const index = hits.findIndex((hit) => hit.id === active?.id && hit.role === active.role);
  useLayoutEffect(() => {
    // A live reply can be replaced or truncated while the search stays open.
    if (active && index === -1) locate(null);
  }, [active, index, locate]);

  if (!open)
    return (
      <button
        ref={trigger}
        type="button"
        className="pi-find-trigger"
        title="查找本对话消息"
        aria-label="查找本对话消息"
        onClick={() => setQuery('')}
      >
        <Search size={15} aria-hidden="true" />
        <span>查找</span>
      </button>
    );

  function step(offset: number) {
    if (!hits.length) return;
    const next =
      index < 0 ? (offset > 0 ? 0 : hits.length - 1) : (index + offset + hits.length) % hits.length;
    locate({ ...hits[next], query: needle });
  }
  let status = '输入关键词';
  if (!entries.length) status = loading ? '正在加载消息' : unavailable ? '历史未取得' : '暂无消息';
  else if (index >= 0)
    status = `${index + 1} / ${hits.length} · ${active?.role === 'user' ? '提问' : '回复'}`;
  else if (hits.length) status = `${hits.length} 条 · 回车定位`;
  else if (needle) status = '无匹配';
  return (
    <div
      className="pi-message-find"
      role="search"
      aria-label="在本对话中查找"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        close();
      }}
    >
      <div className="pi-find-row">
        <input
          ref={input}
          type="search"
          aria-label="查找消息正文"
          placeholder="查找消息正文"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (active) locate(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              event.stopPropagation();
              step(event.key === 'ArrowUp' || event.shiftKey ? -1 : 1);
            }
          }}
        />
        <button
          type="button"
          aria-label="上一条匹配"
          title="上一条匹配 (Shift+Enter)"
          disabled={!hits.length}
          onClick={() => step(-1)}
        >
          <ChevronUp size={17} />
        </button>
        <button
          type="button"
          aria-label="下一条匹配"
          title="下一条匹配 (Enter)"
          disabled={!hits.length}
          onClick={() => step(1)}
        >
          <ChevronDown size={17} />
        </button>
        <button type="button" aria-label="关闭消息查找" title="关闭消息查找 (Esc)" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="pi-find-info">
        {needle && entries.length ? (
          <>
            <span>{historyBefore === null ? '已查至最早' : `已加载 ${entries.length} 轮`}</span>
            {historyBefore != null && (
              <button
                type="button"
                className="pi-find-older"
                aria-label="查找更早一页"
                aria-busy={readingOlder}
                disabled={loading || readingOlder}
                onClick={() => {
                  input.current?.focus({ preventScroll: true });
                  readOlder();
                }}
              >
                <History size={14} aria-hidden="true" />
                {readingOlder ? '读取中…' : '再查一页'}
              </button>
            )}
          </>
        ) : (
          <span>仅本对话已加载的问答正文</span>
        )}
        <span role="status">{status}</span>
      </div>
    </div>
  );
}

// Read only the selected question or public reply. Leave Markdown, copy
// controls and streaming text nodes under React's ownership.
export function positionPiMessage(
  scroller: HTMLElement,
  content: HTMLElement,
  hit: PiMessageTarget,
) {
  const turn = content.querySelector(':scope > [data-find-hit]');
  const body =
    hit.role === 'user'
      ? turn?.querySelector(':scope > .mine > p')
      : (turn?.querySelectorAll(':scope > .assistant > .pi-timeline > :is(.assistant-reply, pre)')[
          hit.block
        ] ?? turn?.querySelector(':scope > .assistant > .pi-answer-body'));
  if (!body) return;
  const rect = body.getBoundingClientRect();
  let top = rect.top;
  // For a long message prefer the actual line when the literal match is
  // contained in a single text node. Formatted spans fall back to the block.
  if (rect.height > scroller.clientHeight * 0.65) {
    const nodes = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const needle = foldMessageText(hit.query);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (node.parentElement?.closest('button, .pi-code-head, .assistant-artifact-heading'))
        continue;
      const text = node.textContent || '';
      const start = foldMessageText(text).indexOf(needle);
      if (start < 0 || start + needle.length > text.length) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + needle.length);
      const line = range.getBoundingClientRect();
      if (line.height) {
        top = line.top;
        break;
      }
    }
  }
  scroller.scrollTo({
    top:
      scroller.scrollTop +
      top -
      scroller.getBoundingClientRect().top -
      Math.min(32, scroller.clientHeight * 0.15),
    behavior: 'instant',
  });
}

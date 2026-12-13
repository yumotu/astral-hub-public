import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { findTranscript, transcriptParts, type FindHit } from './pa-transcript';
import type { conversationState } from './pa-agentcore';
import type { usePaConversationHistory } from './pa-conversation-history';
import './pa-find.css';

export default function PaFind({
  conversation,
  notes,
  history,
  locate,
}: {
  conversation: ReturnType<typeof conversationState> | null;
  notes: Parameters<typeof transcriptParts>[1];
  history: ReturnType<typeof usePaConversationHistory>;
  locate: (hit: FindHit) => void;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const parts = useMemo(() => transcriptParts(conversation, notes), [conversation, notes]);
  const { hits, total } = useMemo(() => findTranscript(parts, query, limit), [parts, query, limit]);
  const selected = Math.min(cursor, hits.length - 1);
  const needle = query.trim();
  const hasNext = conversation && (history.hasOlder || history.failed);
  function change(value: string) {
    setQuery(value);
    setCursor(0);
    setLimit(30);
    list.current?.scrollTo(0, 0);
  }
  function clear() {
    change('');
    input.current?.focus({ preventScroll: true });
  }
  useBackLayer(!!query, clear, 106);
  useLayoutEffect(() => {
    if (!query) return;
    // Loading older messages disables the request button and moves focus to
    // the document. The first Escape still belongs to the active search.
    const dialog = input.current?.closest('dialog');
    const escape = (event: KeyboardEvent) => {
      if (!dialog?.open || event.isComposing || event.keyCode === 229 || event.key !== 'Escape')
        return;
      if (document.activeElement !== document.body && !dialog.contains(document.activeElement))
        return;
      event.preventDefault();
      event.stopPropagation();
      clear();
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [!!query]);
  return (
    <div className="pa-find">
      <div className="pa-find-field">
        <Search size={17} strokeWidth={1.75} aria-hidden />
        <input
          ref={input}
          type="search"
          maxLength={120}
          autoComplete="off"
          spellCheck={false}
          aria-label="查找已加载的消息"
          placeholder={conversation ? '查找当前对话' : '查找委派记录'}
          value={query}
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (!hits.length) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              locate(hits[selected]);
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next =
                (selected + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
              setCursor(next);
              list.current?.querySelectorAll('button')[next]?.scrollIntoView({ block: 'nearest' });
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="清空关键词"
            onClick={() => {
              change('');
              input.current?.focus();
            }}
          >
            <X size={16} aria-hidden />
          </button>
        )}
      </div>
      <p role="status">
        {needle
          ? total
            ? '匹配 ' + total + ' 条 · 最近在前'
            : '已加载的消息中没有匹配'
          : conversation
            ? '仅查找当前已加载的提问和回复'
            : '仅查找此账号本机保存的委派记录'}
      </p>
      <div ref={list} className="pa-find-results">
        {hits.map((hit, i) => (
          <button
            key={hit.id + ':' + hit.role}
            type="button"
            data-selected={i === selected || undefined}
            onClick={() => locate(hit)}
          >
            <span>
              <small>{hit.role === 'user' ? '我' : '星屿'}</small>
              <span>
                {hit.before}
                <mark>{hit.match}</mark>
                {hit.after}
              </span>
            </span>
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden />
          </button>
        ))}
        {total > hits.length && (
          <button type="button" onClick={() => setLimit(limit + 30)}>
            显示更多匹配
          </button>
        )}
      </div>
      {conversation && history.failed && <p role="alert">读取中断，已加载的内容仍可查找。</p>}
      {conversation && (hasNext || history.loading) && (
        <button
          className="pa-find-older"
          type="button"
          disabled={history.loading}
          onClick={history.load}
        >
          {history.loading ? '读取中…' : history.failed ? '重试读取消息' : '查找更早消息'}
        </button>
      )}
      {conversation && !hasNext && !history.loading && needle && <p>已查至最早</p>}
    </div>
  );
}

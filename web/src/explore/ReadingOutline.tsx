import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ListTree } from 'lucide-react';
import type { OutlineEntry } from './reading-outline';

const PAGE_SIZE = 48;

export function ReadingOutline({
  entries,
  onJump,
}: {
  entries: OutlineEntry[];
  onJump: (entry: OutlineEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const id = useId();
  const pages = Math.ceil(entries.length / PAGE_SIZE);

  useLayoutEffect(() => {
    if (!open || !list.current) return;
    list.current.scrollTop = 0;
    list.current.querySelector('button')?.focus({ preventScroll: true });
  }, [open, page]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <div
      className="explore-outline"
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          toggle.current?.focus({ preventScroll: true });
        }
      }}
    >
      <button
        type="button"
        className="explore-button"
        ref={toggle}
        aria-label="原文目录"
        title="原文目录"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <ListTree size={16} aria-hidden="true" />
        目录
      </button>
      {open && (
        <nav className="explore-outline-panel" aria-label="原文目录" id={id}>
          <div className="explore-outline-top">
            原文目录 · {entries.length} 项
            {pages > 1 && (
              <>
                <button
                  type="button"
                  className="explore-icon"
                  disabled={!page}
                  aria-label="上一页目录"
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
                {page + 1} / {pages}
                <button
                  type="button"
                  className="explore-icon"
                  disabled={page + 1 === pages}
                  aria-label="下一页目录"
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          <ol ref={list}>
            {entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((entry) => (
              <li key={entry.sourceOffset}>
                <button
                  type="button"
                  title={entry.text}
                  style={{ paddingInlineStart: 10 + Math.min(entry.level - 1, 3) * 10 }}
                  onClick={() => {
                    setOpen(false);
                    onJump(entry);
                  }}
                >
                  <span>{entry.text}</span>
                  <small>{entry.location}</small>
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}
    </div>
  );
}

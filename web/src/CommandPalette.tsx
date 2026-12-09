import { Search } from 'lucide-react';
import {
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { JSX } from 'react';
import './command-palette.css';
import { lockBodyScroll } from './scroll-lock';

export type PaletteEntry = {
  key: string;
  group: '页面' | '插件' | '最近会话' | '快捷操作';
  label: string;
  hint?: string;
  icon?: ReactNode;
  keywords?: string;
  run: () => void;
};

export type CommandPaletteProps = {
  open: boolean;
  entries: PaletteEntry[];
  onClose: () => void;
};

type Group = PaletteEntry['group'];
type Result = { entry: PaletteEntry; hits: Set<number> };
type Section = { group: Group; items: { result: Result; index: number }[] };

const GROUP_ORDER: readonly Group[] = ['页面', '插件', '最近会话', '快捷操作'];
const SHEET_VIEWPORT = '(max-width: 768px)';
const FOCUSABLE =
  'a[href],button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])';

const subscribeSheetViewport = (notify: () => void) => {
  if (typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(SHEET_VIEWPORT);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};
const isSheetViewport = () =>
  typeof window.matchMedia === 'function' && window.matchMedia(SHEET_VIEWPORT).matches;

/** 查询词按空白拆成多个词，每个词都要匹配；空查询得到一个空词，因而匹配全部。 */
function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** `needle` 的每个字符按顺序出现在 `text` 中即视为匹配（大小写不敏感的子序列匹配）。 */
function containsSubsequence(text: string, needle: string): boolean {
  let from = 0;
  for (const char of needle) {
    const at = text.indexOf(char, from);
    if (at < 0) return false;
    from = at + char.length;
  }
  return true;
}

/** 在 label 中标出被查询词命中的字符位置；只在整词都能于 label 内匹配时才标。 */
function labelHits(label: string, terms: string[]): Set<number> {
  const chars = [...label];
  const hits = new Set<number>();
  for (const term of terms) {
    const needles = [...term];
    const found: number[] = [];
    let next = 0;
    chars.forEach((char, index) => {
      if (next < needles.length && char.toLowerCase() === needles[next]) {
        found.push(index);
        next += 1;
      }
    });
    if (next === needles.length) for (const index of found) hits.add(index);
  }
  return hits;
}

/** 匹配 label、hint 与 keywords；通过筛选的条目按分组顺序排列，组内保持传入顺序。 */
function filterEntries(entries: PaletteEntry[], query: string): Result[] {
  const terms = queryTerms(query);
  const groups: Group[] = [...GROUP_ORDER];
  for (const entry of entries) if (!groups.includes(entry.group)) groups.push(entry.group);
  const results: Result[] = [];
  for (const group of groups) {
    for (const entry of entries) {
      if (entry.group !== group || typeof entry.label !== 'string' || !entry.label) continue;
      const haystack = [entry.label, entry.hint ?? '', entry.keywords ?? ''].join('\n').toLowerCase();
      if (!terms.every((term) => containsSubsequence(haystack, term))) continue;
      results.push({ entry, hits: labelHits(entry.label, terms) });
    }
  }
  return results;
}

function groupResults(results: Result[]): Section[] {
  const sections: Section[] = [];
  results.forEach((result, index) => {
    const last = sections.at(-1);
    if (last?.group === result.entry.group) last.items.push({ result, index });
    else sections.push({ group: result.entry.group, items: [{ result, index }] });
  });
  return sections;
}

function emphasize(label: string, hits: Set<number>): ReactNode {
  if (!hits.size) return label;
  const nodes: ReactNode[] = [];
  let plain = '';
  [...label].forEach((char, index) => {
    if (hits.has(index)) {
      if (plain) nodes.push(plain);
      plain = '';
      nodes.push(<mark key={index}>{char}</mark>);
    } else plain += char;
  });
  if (plain) nodes.push(plain);
  return nodes;
}

/** Tab / Shift+Tab 在面板内循环，不落到面板之外。 */
function trapTab(event: KeyboardEvent, dialog: HTMLElement | null) {
  const focusable = dialog
    ? [
        ...dialog.querySelectorAll<HTMLElement>(FOCUSABLE),
      ].filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0)
    : [];
  if (!focusable.length) return;
  const current = focusable.indexOf(document.activeElement as HTMLElement);
  const leaving = event.shiftKey ? current <= 0 : current < 0 || current === focusable.length - 1;
  if (!leaving) return;
  event.preventDefault();
  (event.shiftKey ? focusable[focusable.length - 1] : focusable[0])?.focus({ preventScroll: true });
}

/** 面板本体。只在 open 时挂载，所以搜索词、高亮与各类监听都随每次打开重新开始。 */
function PaletteDialog({ entries, onClose }: { entries: PaletteEntry[]; onClose: () => void }): JSX.Element {
  const baseId = useId();
  const sheet = useSyncExternalStore(subscribeSheetViewport, isSheetViewport, () => false);
  const [query, setQuery] = useState('');
  // null 表示第一项。按 key 记录：条目在面板打开期间增删或移动时，高亮仍跟随同一条。
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);
  const pressedOnBackdrop = useRef(false);

  const results = useMemo(() => filterEntries(entries, query), [entries, query]);
  const sections = useMemo(() => groupResults(results), [results]);
  // 找不到记录的 key（条目已被移除）时回到第一项，保证高亮永不越界。
  const keyIndex = results.findIndex((result) => result.entry.key === activeKey);
  const active = keyIndex < 0 ? 0 : keyIndex;

  const latest = useRef({ results, active, onClose });
  latest.current = { results, active, onClose };

  const run = (index: number) => {
    const item = latest.current.results[index];
    if (!item) return;
    try {
      item.entry.run();
    } finally {
      latest.current.onClose();
    }
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const input = inputRef.current;
    const focused = document.activeElement;
    const opener =
      focused instanceof HTMLElement && focused !== document.body && focused !== document.documentElement
        ? focused
        : null;
    input?.focus({ preventScroll: true });
    // 面板打开期间，其它逻辑把焦点移出面板时拉回搜索框。
    const keepInside = (event: FocusEvent) => {
      if (event.target instanceof Node && dialog?.contains(event.target)) return;
      input?.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', keepInside);
    return () => {
      document.removeEventListener('focusin', keepInside);
      // 仅当焦点仍在面板内（或已落回 body）时才归还；run() 已把焦点移到别处时不抢。
      const current = document.activeElement;
      const inside = !current || current === document.body || !!dialog?.contains(current);
      if (opener?.isConnected && inside) opener.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    // 计数式滚动锁与其它模态共享；面板本身带 role="dialog"，桌宠的观察器会据此让固定层避让，
    // 这里不写 data-modal-open，避免与观察器互相覆盖。
    return lockBodyScroll();
  }, []);

  useLayoutEffect(() => {
    const list = bodyRef.current;
    const item = activeItemRef.current;
    if (!list || !item) return;
    const visible = list.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    // 底部留出粘性渐隐的高度，当前项不被遮住。
    const top = visible.top + 6;
    const bottom = visible.bottom - 28;
    if (rect.top < top) list.scrollTop += rect.top - top;
    else if (rect.bottom > bottom) list.scrollTop += rect.bottom - bottom;
  }, [active, results]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法组字期间的按键属于候选词操作，不拦截。
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const { results: items, active: index } = latest.current;
      const modified = event.altKey || event.ctrlKey || event.metaKey;
      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowUp': {
          if (modified) return;
          const step = event.key === 'ArrowDown' ? 1 : -1;
          if (items.length) setActiveKey(items[(index + step + items.length) % items.length].entry.key);
          break;
        }
        case 'Enter':
        case 'NumpadEnter': {
          if (modified || event.repeat) return;
          run(index);
          break;
        }
        case 'Escape':
          latest.current.onClose();
          break;
        case 'Tab':
          trapTab(event, dialogRef.current);
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    // 挂在 document 上：即使焦点意外落回 body，键盘操作仍然可用。
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const listId = `${baseId}-list`;
  const activeId = results.length ? `${baseId}-option-${active}` : undefined;

  return (
    <div
      className="cmdk-backdrop ui-backdrop-enter"
      onMouseDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // 按下与松开都发生在遮罩上才算点击，避免从输入框拖选文字到遮罩上时误关。
        const dismiss = pressedOnBackdrop.current && event.target === event.currentTarget;
        pressedOnBackdrop.current = false;
        if (dismiss) onClose();
      }}
    >
      <div
        className={sheet ? 'cmdk ui-sheet-enter' : 'cmdk ui-dialog-enter'}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        ref={dialogRef}
        onMouseDown={(event: ReactMouseEvent<HTMLElement>) => {
          // 点击标题、留白等非交互区域时不把焦点从搜索框移走；滚动条区域除外。
          const target = event.target as Element;
          if (target.closest('input,button,a[href]') || target === bodyRef.current) return;
          event.preventDefault();
        }}
      >
        <div className="cmdk-input-row">
          <Search className="cmdk-input-icon" size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            className="cmdk-input"
            type="text"
            role="combobox"
            aria-label="搜索命令"
            aria-expanded={results.length > 0}
            aria-controls={results.length ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="搜索页面、插件、会话或操作"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveKey(null);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="cmdk-body" ref={bodyRef}>
          {sections.length ? (
            <div className="cmdk-list" id={listId} role="listbox" aria-label="结果">
              {sections.map((section, sectionIndex) => {
                const headingId = `${baseId}-group-${sectionIndex}`;
                return (
                  <div key={section.group} role="group" aria-labelledby={headingId}>
                    <div className="cmdk-group" id={headingId}>
                      {section.group}
                    </div>
                    {section.items.map(({ result, index }) => (
                      <button
                        key={`${index}:${result.entry.key}`}
                        id={`${baseId}-option-${index}`}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={index === active}
                        className="cmdk-item"
                        ref={index === active ? activeItemRef : undefined}
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerMove={(event: ReactPointerEvent<HTMLButtonElement>) => {
                          if (event.pointerType === 'mouse' && index !== active) {
                            setActiveKey(result.entry.key);
                          }
                        }}
                        onClick={() => run(index)}
                      >
                        <span className="cmdk-item-icon" aria-hidden="true">
                          {result.entry.icon}
                        </span>
                        <span className="cmdk-label">{emphasize(result.entry.label, result.hits)}</span>
                        {result.entry.hint ? <span className="cmdk-hint">{result.entry.hint}</span> : null}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="cmdk-empty">
              {query.trim()
                ? `没有找到「${query.trim()}」。可以试试页面名、插件名，或者「主题」。`
                : '暂无可用的页面、插件或操作。'}
            </p>
          )}
        </div>
        <div className="cmdk-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            选择
          </span>
          <span>
            <kbd>Enter</kbd>打开
          </span>
          <span>
            <kbd>Esc</kbd>关闭
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * 全局命令面板（Cmd+K）。open 为 false 时不渲染任何内容；为 true 时挂到 document.body。
 * 只请求关闭（onClose），自身不保存 open 状态。
 */
export function CommandPalette({ open, entries, onClose }: CommandPaletteProps): JSX.Element | null {
  if (!open || typeof document === 'undefined') return null;
  return createPortal(<PaletteDialog entries={entries} onClose={onClose} />, document.body);
}

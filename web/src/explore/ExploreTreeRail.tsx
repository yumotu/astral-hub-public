import { memo, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Bookmark, BookmarkMinus, Check, Search, Trees, X } from 'lucide-react';
import {
  citationLocation,
  RELATION_LABELS,
  type Conversation,
  type Highlight,
  type Relation,
} from './explore-types';
import {
  FIND_LIMIT,
  findEntries,
  findRecords,
  tooLongToFind,
  type FindLocation,
  type FindResult,
} from './local-find';

export type RailTab = 'tree' | 'digest';

type Props = {
  conversations: Conversation[];
  highlights: Highlight[];
  activeId?: string;
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  onSelect: (id: string, highlight?: FindLocation) => void;
  onRemove: (highlight: Highlight) => void;
  busy: boolean;
  digestFocus: RefObject<HTMLButtonElement | null>;
  onClose?: () => void;
  drawerFocus?: RefObject<HTMLButtonElement | null>;
};

type TreeRow = {
  card: Conversation;
  depth: number;
  offset: number;
  center: number;
  location: string;
};

const ROW_HEIGHT = 44;
const INDENT = 24;
const OFFSET = 16;

export function treeRows(cards: Conversation[]) {
  const known = new Map(cards.map((card) => [card.id, card]));
  const children = new Map<string | null, Conversation[]>();
  for (const card of cards) {
    const parentId = known.has(card.parentId ?? '') ? card.parentId : null;
    const siblings = children.get(parentId) ?? [];
    siblings.push(card);
    children.set(parentId, siblings);
  }
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const stack = [...(children.get(null) ?? [])].reverse().map((card) => ({ card, depth: 0 }));
  while (stack.length) {
    const { card, depth } = stack.pop()!;
    if (seen.has(card.id)) continue;
    seen.add(card.id);
    rows.push({
      card,
      depth,
      location: citationLocation(known.get(card.sourceConversationId ?? ''), card),
      offset: OFFSET + Math.min(4, depth) * INDENT,
      center: (rows.length + 0.5) * ROW_HEIGHT,
    });
    const next = children.get(card.id) ?? [];
    for (let index = next.length - 1; index >= 0; index--)
      stack.push({ card: next[index], depth: depth + 1 });
  }
  return rows;
}

const RELATIONS: Relation[] = ['root', 'child', 'divergent', 'branch'];

const Tree = memo(function Tree({
  conversations,
  activeId,
  onSelect,
}: Pick<Props, 'conversations' | 'activeId' | 'onSelect'>) {
  const rows = useMemo(() => treeRows(conversations), [conversations]);
  const index = useMemo(() => new Map(rows.map((row) => [row.card.id, row])), [rows]);

  if (!rows.length) return <p className="explore-rail-empty">创建卡片后，探索路径会出现在这里。</p>;

  return (
    <div className="explore-tree">
      <div className="explore-tree-map">
        <svg
          className="explore-tree-lines"
          aria-hidden="true"
          width="128"
          height={rows.length * ROW_HEIGHT}
        >
          {rows.map(({ card, offset, center }) => {
            // Root-level divergent cards are siblings, but still draw their source edge.
            const sourceId =
              card.relation === 'divergent' ? card.sourceConversationId : card.parentId;
            const origin = sourceId ? index.get(sourceId) : undefined;
            if (!origin) return null;
            const middle = Math.round((origin.center + center) / 2);
            const bend = Math.max(
              3,
              Math.min(origin.offset, offset) - (origin.offset === offset ? 13 : 0),
            );
            return (
              <path
                key={card.id}
                data-relation={card.relation}
                d={`M ${origin.offset} ${origin.center} C ${bend} ${middle}, ${bend} ${center}, ${offset} ${center}`}
              />
            );
          })}
        </svg>
        <ul aria-label="知识树卡片">
          {rows.map(({ card, offset, location }) => (
            <li key={card.id}>
              <button
                type="button"
                data-relation={card.relation}
                aria-current={card.id === activeId ? 'true' : undefined}
                title={card.title}
                style={{ paddingInlineStart: offset - 6 }}
                onClick={() => onSelect(card.id)}
              >
                <span className="explore-tree-dot" aria-hidden="true" />
                <span className="explore-tree-title">
                  {card.title}
                  {location && <small className="explore-location">{location}</small>}
                </span>
                <span className="explore-sr-only"> · {RELATION_LABELS[card.relation]}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="explore-tree-legend" aria-label="卡片关系图例">
        {RELATIONS.map((relation) => (
          <span key={relation} data-relation={relation}>
            <i className="explore-tree-dot" aria-hidden="true" /> {RELATION_LABELS[relation]}
          </span>
        ))}
      </div>
    </div>
  );
});

function waitingTime(createdAt: string) {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return '待消化';
  const days = Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
  return days === 0 ? '今天标记' : `等待 ${days} 天`;
}

const Digest = memo(function Digest({
  conversations,
  highlights,
  onSelect,
  onRemove,
  busy,
}: Pick<Props, 'conversations' | 'highlights' | 'onSelect' | 'onRemove' | 'busy'>) {
  const cardTitles = new Map(conversations.map((card) => [card.id, card.title]));
  return (
    <>
      {!highlights.length && (
        <p className="explore-rail-empty">划选正文并加入待消化，也可以直接摘录一条回复。</p>
      )}
      <ul className="explore-digest-list">
        {[...highlights]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((highlight) => {
            const digested = highlight.status === 'digested';
            return (
              <li className="explore-digest-item" key={highlight.id}>
                <blockquote>{highlight.quote}</blockquote>
                <div className="explore-digest-meta">
                  <button
                    type="button"
                    onClick={() => onSelect(highlight.conversationId, highlight)}
                    title={cardTitles.get(highlight.conversationId)}
                  >
                    {cardTitles.get(highlight.conversationId) ?? '探索卡片'}
                  </button>
                  <span>
                    {digested ? (
                      <>
                        <Check size={13} aria-hidden="true" /> 已消化
                      </>
                    ) : (
                      waitingTime(highlight.createdAt)
                    )}
                  </span>
                  {!digested && (
                    <button
                      type="button"
                      className="explore-remove-excerpt"
                      disabled={busy}
                      aria-haspopup="dialog"
                      onClick={() => onRemove(highlight)}
                    >
                      <BookmarkMinus size={14} aria-hidden="true" /> 移除摘录
                    </button>
                  )}
                </div>
              </li>
            );
          })}
      </ul>
    </>
  );
});

function Snippet({ before, match, after }: FindResult['title']) {
  return (
    <>
      {before}
      {match && <mark>{match}</mark>}
      {after}
    </>
  );
}

export function ExploreTreeRail({
  conversations,
  highlights,
  activeId,
  tab,
  onTab,
  onSelect,
  onRemove,
  busy,
  digestFocus,
  onClose,
  drawerFocus,
}: Props) {
  const id = useId();
  const pending = highlights.filter((highlight) => highlight.status === 'pending').length;
  const [expanded, setExpanded] = useState(false);
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const composing = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const entries = useMemo(
    () => (expanded ? findEntries(conversations, highlights, tab) : []),
    [expanded, conversations, highlights, tab],
  );
  const results = useMemo(() => findRecords(entries, query), [entries, query]);
  const filtering = !!query;
  const tooLong = tooLongToFind(query);

  function reset(close: boolean) {
    composing.current = false;
    setValue('');
    setQuery('');
    if (close) {
      setExpanded(false);
      toggle.current?.focus();
    } else input.current?.focus();
  }

  function moveResult(event: KeyboardEvent<HTMLElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      reset(!value);
      return;
    }
    const inField = event.target === input.current;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && !(inField && event.key === 'Enter'))
      return;
    const buttons = Array.from(
      list.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [],
    );
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'ArrowUp') {
      if (inField) buttons.at(-1)?.focus();
      else if (index === 0) input.current?.focus();
      else buttons[index - 1]?.focus();
    } else buttons[index + 1]?.focus();
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    const target = (
      { ArrowLeft: 'tree', ArrowRight: 'digest', Home: 'tree', End: 'digest' } as const
    )[event.key as 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'];
    if (!target) return;
    event.preventDefault();
    onTab(target);
    document.getElementById(id + target)?.focus();
  }

  return (
    <aside className="explore-rail" aria-label="探索导航">
      <div className="explore-rail-top">
        <div role="tablist" aria-label="探索导航" className="explore-rail-tabs">
          <button
            id={id + 'tree'}
            type="button"
            role="tab"
            aria-controls={id + (filtering && tab === 'tree' ? 'results' : 'tree-panel')}
            aria-selected={tab === 'tree'}
            tabIndex={tab === 'tree' ? 0 : -1}
            onClick={() => onTab('tree')}
            onKeyDown={moveTab}
          >
            <Trees size={16} aria-hidden="true" /> 知识树
          </button>
          <button
            id={id + 'digest'}
            ref={digestFocus}
            type="button"
            role="tab"
            aria-controls={id + (filtering && tab === 'digest' ? 'results' : 'digest-panel')}
            aria-selected={tab === 'digest'}
            tabIndex={tab === 'digest' ? 0 : -1}
            onClick={() => onTab('digest')}
            onKeyDown={moveTab}
          >
            <Bookmark size={15} aria-hidden="true" /> 待消化{' '}
            <span className="explore-count">{pending}</span>
          </button>
        </div>
        <button
          ref={toggle}
          type="button"
          className="explore-icon"
          aria-label="查找探索记录"
          title="查找探索记录"
          aria-expanded={expanded}
          aria-controls={expanded ? id + 'find' : undefined}
          onClick={() => (expanded ? reset(true) : setExpanded(true))}
        >
          <Search size={16} aria-hidden="true" />
        </button>
        {onClose && (
          <button
            ref={drawerFocus}
            type="button"
            className="explore-icon"
            aria-label="收起探索导航"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && (
        <div className="explore-find" role="search" id={id + 'find'}>
          <div>
            <input
              ref={input}
              autoFocus
              role="searchbox"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-label={tab === 'tree' ? '查找知识树' : '查找待消化'}
              aria-describedby={id + 'range'}
              placeholder={tab === 'tree' ? '查找知识树' : '查找待消化'}
              value={value}
              onKeyDown={moveResult}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(event) => {
                composing.current = false;
                setQuery(event.currentTarget.value.trim());
              }}
              onChange={(event) => {
                setValue(event.currentTarget.value);
                if (!composing.current) setQuery(event.currentTarget.value.trim());
              }}
            />
            {value && (
              <button
                type="button"
                className="explore-icon"
                aria-label="清空查找"
                onClick={() => reset(false)}
              >
                <X size={15} aria-hidden="true" />
              </button>
            )}
          </div>
          <small id={id + 'range'}>
            {tab === 'tree'
              ? '本地查找标题、引用、导入原文和已加载对话'
              : '本地查找摘录和所属标题，含已消化'}
          </small>
        </div>
      )}
      {filtering && (
        <div
          className="explore-rail-content"
          role="tabpanel"
          key={tab + query}
          id={id + 'results'}
          aria-labelledby={id + tab}
        >
          <p className="explore-find-count" role="status">
            {tooLong
              ? '查找词过长，请缩短至 ' + FIND_LIMIT + ' 个字符以内。'
              : !entries.length
                ? tab === 'tree'
                  ? '暂无探索卡片。'
                  : '暂无摘录。'
                : results.length
                  ? '找到 ' + results.length + ' 条记录'
                  : '没有匹配的记录，试试其他关键词。'}
          </p>
          <ul
            className="explore-find-results"
            ref={list}
            aria-label="查找结果"
            onKeyDown={moveResult}
          >
            {results.map((result) => (
              <li key={result.key}>
                <button
                  type="button"
                  disabled={result.unavailable}
                  aria-current={tab === 'tree' && result.cardId === activeId ? 'true' : undefined}
                  onClick={() => onSelect(result.cardId, result.jump)}
                >
                  <span>
                    <Snippet {...result.title} />
                  </span>
                  <small>
                    {result.kind} · #{result.number}
                    {result.context && (
                      <>
                        {' '}
                        · {result.label}　<Snippet {...result.context} />
                      </>
                    )}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div
        className="explore-rail-content"
        role="tabpanel"
        id={id + 'tree-panel'}
        aria-labelledby={id + 'tree'}
        hidden={filtering || tab !== 'tree'}
      >
        <Tree conversations={conversations} activeId={activeId} onSelect={onSelect} />
      </div>
      <div
        className="explore-rail-content"
        role="tabpanel"
        id={id + 'digest-panel'}
        aria-labelledby={id + 'digest'}
        hidden={filtering || tab !== 'digest'}
      >
        <Digest
          conversations={conversations}
          highlights={highlights}
          onSelect={onSelect}
          onRemove={onRemove}
          busy={busy}
        />
      </div>
    </aside>
  );
}

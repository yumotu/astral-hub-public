import { useId, useMemo, type KeyboardEvent, type RefObject } from 'react';
import { Bookmark, Check, Orbit, Trees, X } from 'lucide-react';
import {
  RELATION_LABELS,
  type Conversation,
  type Highlight,
  type MindNode,
  type Relation,
} from './explore-types';

export type RailTab = 'tree' | 'digest';

type Props = {
  conversations: Conversation[];
  highlights: Highlight[];
  nodes: MindNode[];
  activeId?: string;
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  onSelect: (id: string) => void;
  onOpenHighlight: (highlight: Highlight) => void;
  onOpenUniverse?: (nodeId?: string) => void;
  onClose?: () => void;
  drawerFocus?: RefObject<HTMLButtonElement | null>;
  canVerify: boolean;
};

type TreeRow = {
  card: Conversation;
  depth: number;
  offset: number;
  center: number;
};

const ROW_HEIGHT = 44;
const INDENT = 24;
const OFFSET = 16;

function treeRows(cards: Conversation[]) {
  const known = new Set(cards.map(({ id }) => id));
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

function Tree({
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
          {rows.map(({ card, offset }) => (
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
                <span className="explore-tree-title">{card.title}</span>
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
}

function waitingTime(createdAt: string) {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return '待消化';
  const days = Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
  return days === 0 ? '今天标记' : `等待 ${days} 天`;
}

export function ExploreTreeRail({
  conversations,
  highlights,
  nodes,
  activeId,
  tab,
  onTab,
  onSelect,
  onOpenHighlight,
  onOpenUniverse,
  onClose,
  drawerFocus,
  canVerify,
}: Props) {
  const id = useId();
  const pending = highlights.filter((highlight) => highlight.status === 'pending').length;
  const cardTitles = new Map(conversations.map((card) => [card.id, card.title]));
  const nodesByHighlight = new Map(nodes.map((node) => [node.highlightId, node.id]));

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
            aria-controls={id + 'tree-panel'}
            aria-selected={tab === 'tree'}
            tabIndex={tab === 'tree' ? 0 : -1}
            onClick={() => onTab('tree')}
            onKeyDown={moveTab}
          >
            <Trees size={16} aria-hidden="true" /> 知识树
          </button>
          <button
            id={id + 'digest'}
            type="button"
            role="tab"
            aria-controls={id + 'digest-panel'}
            aria-selected={tab === 'digest'}
            tabIndex={tab === 'digest' ? 0 : -1}
            onClick={() => onTab('digest')}
            onKeyDown={moveTab}
          >
            <Bookmark size={15} aria-hidden="true" /> 待消化{' '}
            <span className="explore-count">{pending}</span>
          </button>
        </div>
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
      <div
        className="explore-rail-content"
        role="tabpanel"
        id={id + 'tree-panel'}
        aria-labelledby={id + 'tree'}
        hidden={tab !== 'tree'}
      >
        <Tree conversations={conversations} activeId={activeId} onSelect={onSelect} />
      </div>
      <div
        className="explore-rail-content"
        role="tabpanel"
        id={id + 'digest-panel'}
        aria-labelledby={id + 'digest'}
        hidden={tab !== 'digest'}
      >
        {!highlights.length && (
          <p className="explore-rail-empty">划选正文并加入待消化，也可以直接摘录一条回复。</p>
        )}
        <ul className="explore-digest-list">
          {[...highlights]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((highlight) => {
              const digested = highlight.status === 'digested';
              const nodeId = nodesByHighlight.get(highlight.id);
              return (
                <li className="explore-digest-item" key={highlight.id}>
                  <blockquote>{highlight.quote}</blockquote>
                  <div className="explore-digest-meta">
                    <button
                      type="button"
                      onClick={() => onSelect(highlight.conversationId)}
                      title={cardTitles.get(highlight.conversationId)}
                    >
                      {cardTitles.get(highlight.conversationId) ?? '探索卡片'}
                    </button>
                    <span>
                      {digested ? (
                        <>
                          <Check size={13} aria-hidden="true" /> 已点亮
                        </>
                      ) : (
                        waitingTime(highlight.createdAt)
                      )}
                    </span>
                  </div>
                  {digested && nodeId && onOpenUniverse && (
                    <button
                      type="button"
                      className="explore-digest-action"
                      onClick={() => onOpenUniverse(nodeId)}
                    >
                      <Orbit size={15} aria-hidden="true" /> 在思维宇宙查看
                    </button>
                  )}
                  {!digested && canVerify && (
                    <button
                      type="button"
                      className="explore-digest-action"
                      onClick={() => onOpenHighlight(highlight)}
                    >
                      用自己的话复述
                    </button>
                  )}
                </li>
              );
            })}
        </ul>
      </div>
    </aside>
  );
}

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  ChevronRight,
  FileText,
  Layers3,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  MAX_QUESTION_LENGTH,
  RELATION_LABELS,
  type Conversation,
  type ExploreQuote,
  type Highlight,
  type MindNode,
} from './explore-types';

type SelectionAction = 'child' | 'divergent' | 'highlight';
type Selection = { quote: ExploreQuote; top: number; left: number; below: boolean };

export type StageProps = {
  cards: Conversation[];
  active?: Conversation;
  highlights: Highlight[];
  anchors: MindNode[];
  draft: string;
  focusTarget?: 'composer' | 'reading';
  busy: boolean;
  sending: boolean;
  composeError?: string;
  onDraft: (text: string) => void;
  onSend: () => void;
  onActivate: (id: string) => void;
  onCreate: () => void;
  onImport: () => void;
  onRename: () => void;
  onDelete: () => void;
  onDiverge: () => void;
  onBranch: (messageId: string) => void;
  onTerm: (quote: ExploreQuote) => void;
  onSelection: (action: SelectionAction, quote: ExploreQuote) => void;
  onHighlight: (id: string) => void;
};

const QUICK_QUESTIONS = {
  child: [
    '这段内容的核心概念是什么？',
    '它和上层卡片的主题有什么关系？',
    '可以用一个具体例子解释它吗？',
  ],
  divergent: [
    '有哪些容易与这里的说法混淆的概念？',
    '从另一个领域看，可以怎样类比？',
    '是否存在反例或适用范围的边界？',
  ],
};

function readSelection(body: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  function sourceFor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest<HTMLElement>('[data-explore-source]');
  }
  const source = sourceFor(range.startContainer);
  const text = range.toString();
  if (!source || source !== sourceFor(range.endContainer) || !body.contains(source) || !text.trim())
    return null;
  return { range, quote: { text, messageId: source.dataset.messageId || undefined } };
}

function useSelectionToolbar(
  frameRef: RefObject<HTMLElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  disabled: boolean,
) {
  const [selection, setSelection] = useState<Selection | null>(null);
  useEffect(() => {
    const frame = frameRef.current;
    const body = bodyRef.current;
    if (!frame || !body || disabled) {
      setSelection(null);
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    function update() {
      if (!frame || !body) return;
      const captured = readSelection(body);
      if (!captured) {
        if (
          !frame.querySelector('.explore-selection:focus-within') ||
          !window.getSelection()?.isCollapsed
        ) {
          setSelection(null);
        }
        return;
      }
      const { range, quote } = captured;

      const frameBounds = frame.getBoundingClientRect();
      const bodyBounds = body.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewTop = Math.max(bodyBounds.top, viewport?.offsetTop ?? 0);
      const viewBottom = Math.min(
        bodyBounds.bottom,
        (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
      );
      const visibleRects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.bottom > viewTop && rect.top < viewBottom,
      );
      if (!visibleRects.length) {
        setSelection(null);
        return;
      }

      const first = visibleRects[0];
      const last = visibleRects[visibleRects.length - 1];
      const below = first.top - viewTop < 58;
      const anchor = below && last.bottom + 64 < viewBottom ? last : first;
      const half = Math.min(153, (frameBounds.width - 22) / 2);
      const left = Math.max(
        half + 8,
        Math.min(frameBounds.width - half - 8, anchor.x + anchor.width / 2 - frameBounds.left),
      );
      const edge = below ? Math.min(viewBottom - 58, anchor.bottom + 8) : first.top - 8;
      const top = Math.max(viewTop + (below ? 4 : 54), edge) - frameBounds.top;
      setSelection({ quote, top, left, below });
    }

    function schedule(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(update, delay);
    }
    const mouse = () => schedule(20);
    const touch = () => schedule(150);
    const change = () => schedule(100);
    const scroll = () => schedule(30);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        window.getSelection()?.removeAllRanges();
        setSelection(null);
      }
    };

    document.addEventListener('mouseup', mouse);
    document.addEventListener('touchend', touch, { passive: true });
    document.addEventListener('selectionchange', change);
    frame.addEventListener('keydown', escape);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', scroll);
    window.visualViewport?.addEventListener('resize', scroll);
    window.visualViewport?.addEventListener('scroll', scroll);
    schedule(0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mouseup', mouse);
      document.removeEventListener('touchend', touch);
      document.removeEventListener('selectionchange', change);
      frame.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', scroll);
      window.visualViewport?.removeEventListener('resize', scroll);
      window.visualViewport?.removeEventListener('scroll', scroll);
    };
  }, [frameRef, bodyRef, disabled]);
  return {
    selection,
    clearSelection: () => {
      setSelection(null);
      window.getSelection()?.removeAllRanges();
    },
  };
}

type TextPart = { text: string; term: boolean };
function textParts(text: string, allowTerms: boolean): TextPart[] {
  if (!allowTerms) return [{ text, term: false }];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\[\[([^\[\]\r\n]+)\]\]/gu)) {
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index), term: false });
    parts.push({ text: match[1], term: !!match[1].trim() });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), term: false });
  return parts;
}

function SourceText({
  parts,
  highlights,
  messageId,
  onTerm,
  busy,
}: {
  parts: TextPart[];
  highlights: Highlight[];
  messageId?: string;
  onTerm: (quote: ExploreQuote) => void;
  busy: boolean;
}) {
  const fullText = parts.map((part) => part.text).join('');
  const marked = highlights.flatMap(({ quote, status }) => {
    const start = quote.length ? fullText.indexOf(quote) : -1;
    return start < 0 ? [] : [{ start, end: start + quote.length, digested: status === 'digested' }];
  });
  let cursor = 0;
  return (
    <div className="explore-source-text" data-explore-source="" data-message-id={messageId}>
      {parts.map(({ text, term }, index) => {
        const start = cursor;
        const end = (cursor += text.length);
        const overlapping = marked.filter((range) => range.start < end && range.end > start);
        const edges = [
          ...new Set([
            start,
            ...overlapping.flatMap((range) => [
              Math.max(start, range.start),
              Math.min(end, range.end),
            ]),
            end,
          ]),
        ].sort((a, b) => a - b);
        const content = edges.slice(0, -1).map((from, edge) => {
          const value = fullText.slice(from, edges[edge + 1]);
          const matching = overlapping.filter((range) => range.start <= from && range.end > from);
          return matching.length ? (
            <mark key={from} data-digested={matching.some((range) => range.digested)}>
              {value}
            </mark>
          ) : (
            value
          );
        });
        return term ? (
          <button
            key={index}
            type="button"
            className="explore-term"
            aria-label={`深挖术语：${text}`}
            disabled={busy}
            onClick={() => {
              if (!window.getSelection()?.toString().trim()) onTerm({ text, messageId });
            }}
          >
            {content}
          </button>
        ) : (
          <span key={index}>{content}</span>
        );
      })}
    </div>
  );
}

function firstSentence(parts: TextPart[]) {
  const text = parts.map((part) => part.text).join('');
  const first = text.match(/^[\s\S]*?(?:[。！？!?]|\.(?=\s|$))/u)?.[0];
  return first || text;
}

function StackLayer({
  card,
  role,
  onActivate,
}: {
  card?: Conversation;
  role: 'parent' | 'grandparent';
  onActivate: (id: string) => void;
}) {
  const layer = role === 'parent' ? 'layer-1' : 'layer-2';
  if (!card) return <div className={`explore-stack-backplate ${layer}`} aria-hidden="true" />;
  return (
    <button
      type="button"
      className="explore-card explore-ancestor"
      data-role={role}
      data-relation={card.relation}
      aria-label={`返回${role === 'parent' ? '上层' : '上上层'}：${card.title}`}
      onClick={() => onActivate(card.id)}
    >
      <ArrowUp size={13} aria-hidden="true" />
      <span>{card.title}</span>
    </button>
  );
}

function ActiveCard(props: StageProps & { card: Conversation }) {
  const {
    card,
    draft,
    focusTarget,
    busy,
    sending,
    composeError,
    anchors,
    highlights,
    onDraft,
    onSend,
    onRename,
    onDelete,
    onDiverge,
    onBranch,
    onTerm,
    onSelection,
    onHighlight,
  } = props;
  const frame = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { selection, clearSelection } = useSelectionToolbar(frame, body, busy);
  const count = card.messages.length;
  const lastCount = useRef(count);
  const formError =
    draft.length > MAX_QUESTION_LENGTH
      ? `问题最多 ${MAX_QUESTION_LENGTH.toLocaleString()} 个字符。请缩短后发送。`
      : composeError;

  useLayoutEffect(() => {
    if (focusTarget === 'composer') composer.current?.focus({ preventScroll: true });
    if (focusTarget === 'reading') heading.current?.focus({ preventScroll: true });
  }, [focusTarget]);
  useLayoutEffect(() => {
    if (body.current && count > lastCount.current)
      body.current.scrollTop = body.current.scrollHeight;
    lastCount.current = count;
  }, [count]);

  const questions =
    card.relation === 'child' || card.relation === 'divergent'
      ? QUICK_QUESTIONS[card.relation]
      : [];
  const sources = new Map<string | null, Highlight[]>();
  for (const highlight of highlights) {
    const ownSource = sources.get(highlight.messageId) ?? [];
    ownSource.push(highlight);
    sources.set(highlight.messageId, ownSource);
  }
  const imported = card.importText !== null ? textParts(card.importText, true) : null;

  function takeSelection(action: SelectionAction) {
    if (!selection || !body.current) return;
    const freshlySelected = readSelection(body.current);
    // A touch press can collapse the selection just before the click lands.
    const quote =
      freshlySelected?.quote ?? (window.getSelection()?.isCollapsed ? selection.quote : null);
    if (quote) onSelection(action, quote);
  }

  return (
    <article
      ref={frame}
      className="explore-card explore-card-active"
      data-role="active"
      data-relation={card.relation}
      aria-labelledby="explore-card-title"
    >
      <header className="explore-card-head">
        <div className="explore-card-title">
          <span className="explore-relation">
            <i aria-hidden="true" />
            {RELATION_LABELS[card.relation]}
          </span>
          <h2 ref={heading} id="explore-card-title" tabIndex={-1} title={card.title}>
            {card.title}
          </h2>
        </div>
        <div className="explore-card-actions">
          <button
            type="button"
            className="explore-icon"
            aria-label="发散关联卡片"
            title="发散关联卡片"
            disabled={busy}
            onClick={onDiverge}
          >
            <ArrowRight size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="explore-icon"
            aria-label="重命名卡片"
            title="重命名卡片"
            disabled={busy}
            onClick={onRename}
          >
            <Pencil size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="explore-icon explore-delete"
            aria-label="删除卡片"
            title="删除卡片"
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="explore-card-body" ref={body}>
        {card.anchor !== null && (
          <details className="explore-anchor">
            <summary>
              <Bookmark size={14} aria-hidden="true" />
              <span>锚点</span>
              <span className="explore-anchor-preview">{card.anchor}</span>
            </summary>
            <blockquote>{card.anchor}</blockquote>
          </details>
        )}
        {imported && (
          <section className="explore-entry">
            <h3>
              <FileText size={15} aria-hidden="true" /> 文献原文
            </h3>
            <SourceText
              parts={imported}
              highlights={sources.get(null) ?? []}
              onTerm={onTerm}
              busy={busy}
            />
            <div className="explore-turn-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => onSelection('highlight', { text: firstSentence(imported) })}
              >
                <Bookmark size={14} aria-hidden="true" /> 摘录首句
              </button>
            </div>
          </section>
        )}
        {card.messages.map((message) => {
          const assistant = message.role === 'assistant';
          const parts = textParts(message.text, assistant);
          return (
            <section key={message.id} className="explore-entry" data-role={message.role}>
              <h3>
                {assistant ? (
                  <>
                    <Sparkles size={15} aria-hidden="true" /> 助手
                  </>
                ) : (
                  '你'
                )}
              </h3>
              <SourceText
                parts={parts}
                highlights={sources.get(message.id) ?? []}
                messageId={message.id}
                onTerm={onTerm}
                busy={busy}
              />
              {assistant && (
                <div className="explore-turn-actions">
                  <button type="button" disabled={busy} onClick={() => onBranch(message.id)}>
                    <ArrowDownRight size={14} aria-hidden="true" /> 从此轮分支
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onSelection('highlight', {
                        text: firstSentence(parts),
                        messageId: message.id,
                      })
                    }
                  >
                    <Bookmark size={14} aria-hidden="true" /> 摘录首句
                  </button>
                </div>
              )}
            </section>
          );
        })}
        {!count && !sending && (
          <div className="explore-card-guide">
            <p>
              {card.anchor !== null
                ? '围绕锚点提出自己的问题，或先选一个快捷提问。'
                : card.relation === 'branch'
                  ? '已从选中的回复分支，可以在这里继续提问。'
                  : '输入问题，开始探索。'}
            </p>
            {questions.length > 0 && (
              <div className="explore-starters" aria-label="快捷提问">
                {questions.map((question) => (
                  <button
                    type="button"
                    key={question}
                    onClick={() => {
                      onDraft(draft ? `${draft}\n${question}` : question);
                      composer.current?.focus({ preventScroll: true });
                    }}
                  >
                    {question}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {anchors.length > 0 && (
          <div className="explore-anchors-used">
            <Sparkles size={14} aria-hidden="true" />
            <span>刚刚引用的知识锚点</span>
            {anchors.map((node) => (
              <button type="button" key={node.id} onClick={() => onHighlight(node.highlightId)}>
                {node.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <form
        className="explore-composer"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        {sending && (
          <p role="status" className="explore-composer-status">
            正在等待回复… 可以继续编辑下一条问题。
          </p>
        )}
        {formError && (
          <p role="alert" className="explore-error">
            {formError}
          </p>
        )}
        <div className="explore-composer-box">
          <textarea
            ref={composer}
            rows={2}
            aria-label="探索问题"
            placeholder="输入你的问题"
            value={draft}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!busy && draft.trim() && draft.length <= MAX_QUESTION_LENGTH) onSend();
              }
            }}
          />
          <button
            type="submit"
            className="explore-send"
            aria-label="发送探索问题"
            title="发送（Ctrl / ⌘ + Enter）"
            disabled={busy || !draft.trim() || draft.length > MAX_QUESTION_LENGTH}
          >
            <ArrowUp size={20} aria-hidden="true" />
          </button>
        </div>
      </form>

      {selection && !busy && (
        <div
          className="explore-selection"
          role="group"
          aria-label="划词操作"
          data-below={selection.below}
          style={
            {
              '--explore-selection-x': `${selection.left}px`,
              '--explore-selection-y': `${selection.top}px`,
            } as CSSProperties
          }
          onPointerDown={(event) => {
            if (event.pointerType !== 'touch') event.preventDefault();
          }}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              window.getSelection()?.isCollapsed
            )
              clearSelection();
          }}
        >
          <button type="button" onClick={() => takeSelection('child')}>
            <ArrowUpRight size={15} aria-hidden="true" /> 深挖
          </button>
          <button type="button" onClick={() => takeSelection('divergent')}>
            <ArrowRight size={15} aria-hidden="true" /> 发散
          </button>
          <button type="button" onClick={() => takeSelection('highlight')}>
            <Bookmark size={15} aria-hidden="true" /> 待消化
          </button>
        </div>
      )}
    </article>
  );
}

export function ExploreCardStage(props: StageProps & { emptyMessage?: ReactNode }) {
  const { active, cards, onActivate, onCreate, onImport, busy, emptyMessage } = props;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const parent = active?.parentId ? byId.get(active.parentId) : undefined;
  const grandparent = parent?.parentId ? byId.get(parent.parentId) : undefined;
  const siblings = cards.filter((card) => card.parentId === active?.parentId);
  const activeIndex = siblings.findIndex((card) => card.id === active?.id);
  const previous = siblings[activeIndex - 1];
  const next = siblings[activeIndex + 1];
  const trail = active ? [active] : [];
  const seen = new Set(trail.map((card) => card.id));
  let ancestor = parent;
  while (ancestor && !seen.has(ancestor.id)) {
    seen.add(ancestor.id);
    trail.unshift(ancestor);
    ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
  }

  return (
    <section className="explore-stage" aria-label="探索卡片舞台">
      {active && (
        <div className="explore-path">
          <nav className="explore-breadcrumb" aria-label="当前探索路径">
            <ol>
              {trail.map((card) => (
                <li key={card.id}>
                  {card.id === active.id ? (
                    <span aria-current="page" title={card.title}>
                      {card.title}
                    </span>
                  ) : (
                    <>
                      <button type="button" title={card.title} onClick={() => onActivate(card.id)}>
                        {card.title}
                      </button>
                      <ChevronRight size={13} aria-hidden="true" />
                    </>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          {(previous || next) && (
            <div className="explore-siblings" aria-label="同层卡片">
              <button
                type="button"
                className="explore-icon"
                disabled={!previous}
                aria-label={previous ? `上一张同层卡片：${previous.title}` : '上一张同层卡片'}
                onClick={() => previous && onActivate(previous.id)}
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="explore-icon"
                disabled={!next}
                aria-label={next ? `下一张同层卡片：${next.title}` : '下一张同层卡片'}
                onClick={() => next && onActivate(next.id)}
              >
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="explore-deck">
        <StackLayer card={grandparent} role="grandparent" onActivate={onActivate} />
        <StackLayer card={parent} role="parent" onActivate={onActivate} />
        {previous && (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="explore-card explore-ancestor explore-side-card"
            data-role="sibling-left"
            data-relation={previous.relation}
            onClick={() => onActivate(previous.id)}
          >
            <span>{previous.title}</span>
          </button>
        )}
        {next && (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="explore-card explore-ancestor explore-side-card"
            data-role="sibling-right"
            data-relation={next.relation}
            onClick={() => onActivate(next.id)}
          >
            <span>{next.title}</span>
          </button>
        )}
        {active ? (
          <ActiveCard key={active.id} card={active} {...props} />
        ) : (
          <article
            className="explore-card explore-card-empty"
            data-role="active"
            data-relation="root"
          >
            <span className="explore-empty-icon">
              <Layers3 size={23} aria-hidden="true" />
            </span>
            <h2>{emptyMessage ? '探索卡片' : '开始一次探索'}</h2>
            {emptyMessage ?? (
              <>
                <p>从一个问题开始，或粘贴文献节选来划词深挖。</p>
                <div className="explore-empty-actions">
                  <button
                    type="button"
                    className="explore-button explore-primary"
                    disabled={busy}
                    onClick={onCreate}
                  >
                    <Plus size={16} aria-hidden="true" /> 新建卡片
                  </button>
                  <button
                    type="button"
                    className="explore-button"
                    disabled={busy}
                    onClick={onImport}
                  >
                    <FileText size={16} aria-hidden="true" /> 导入文献
                  </button>
                </div>
              </>
            )}
          </article>
        )}
      </div>
    </section>
  );
}

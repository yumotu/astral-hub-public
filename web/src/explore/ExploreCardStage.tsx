import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from 'react';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  CornerUpLeft,
  ChevronRight,
  FileText,
  Layers3,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ReadingOutline } from './ReadingOutline';
import { readingOutline } from './reading-outline';
import { trackReading } from './reading-position-dom';
import {
  citationLocation,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_LENGTH,
  RELATION_LABELS,
  type Conversation,
  type ExploreQuote,
  type Highlight,
} from './explore-types';

type SelectionAction = 'child' | 'divergent' | 'highlight';
type QuoteRelation = Exclude<SelectionAction, 'highlight'>;
type QuoteTarget = { quote: ExploreQuote; origin: Range | HTMLElement };
type Selection = QuoteTarget & { top: number; left: number };

export type StageProps = {
  readingScope: string;
  cards: Conversation[];
  active?: Conversation;
  highlights: Highlight[];
  draft: string;
  jump?: ExploreQuote;
  onJump: (id: string, quote: ExploreQuote) => void;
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
  onSelection: (
    action: SelectionAction,
    quote: ExploreQuote,
    question?: string,
  ) => Promise<boolean>;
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

function readSelection(body: HTMLElement): QuoteTarget | null {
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
  const prefix = document.createRange();
  prefix.selectNodeContents(source);
  prefix.setEnd(range.startContainer, range.startOffset);
  return {
    origin: range.cloneRange(),
    quote: {
      text,
      sourceOffset: prefix.toString().length,
      messageId: source.dataset.messageId || undefined,
    },
  };
}

function useSelectionToolbar(
  frameRef: RefObject<HTMLElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  toolbarRef: RefObject<HTMLFormElement | null>,
  disabled: boolean,
) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const hasToolbar = selection !== null;
  const pinned = useRef<QuoteTarget | null>(null);

  function clearSelection() {
    pinned.current = null;
    if (bodyRef.current && readSelection(bodyRef.current)) window.getSelection()?.removeAllRanges();
    setSelection(null);
  }

  function place(target: QuoteTarget | null) {
    const frame = frameRef.current;
    const body = bodyRef.current;
    if (!frame || !body || !target) {
      setSelection(null);
      return;
    }
    const frameBounds = frame.getBoundingClientRect();
    const bodyBounds = body.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewTop = Math.max(bodyBounds.top, viewport?.offsetTop ?? 0);
    const viewBottom = Math.min(
      frameBounds.bottom,
      (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
    );
    const visibleRects = Array.from(target.origin.getClientRects()).filter(
      (rect) =>
        rect.width > 0 &&
        rect.bottom > viewTop &&
        rect.top < bodyBounds.bottom &&
        rect.top < viewBottom,
    );
    const first = visibleRects[0];
    const last = visibleRects.at(-1);
    if (!first && pinned.current !== target) {
      setSelection(null);
      return;
    }

    const half = Math.min(164, (frameBounds.width - 16) / 2);
    const height = toolbarRef.current?.offsetHeight ?? 123;
    const x = first ? (first.left + first.right) / 2 - frameBounds.left : frameBounds.width / 2;
    const below = (last?.bottom ?? viewTop) + 8;
    const above = (first?.top ?? viewTop) - height - 8;
    const minTop = Math.min(viewTop + 4, viewBottom - height - 4);
    const top = below + height <= viewBottom - 4 ? below : Math.max(minTop, above);
    setSelection({
      ...target,
      top: Math.max(4, top - frameBounds.top),
      left: Math.max(half + 6, Math.min(frameBounds.width - half - 6, x)),
    });
  }

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let timer: ReturnType<typeof setTimeout>;

    const schedule = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        place(pinned.current ?? (disabled ? null : readSelection(body)));
      }, delay);
    };

    const mouse = () => schedule(20);
    const touch = () => schedule(150);
    const change = () => schedule(90);
    const scroll = () => schedule(30);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolbarRef.current?.contains(event.target))
        pinned.current = null;
      schedule(30);
    };

    document.addEventListener('mouseup', mouse);
    document.addEventListener('touchend', touch, { passive: true });
    document.addEventListener('selectionchange', change);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', scroll);
    window.visualViewport?.addEventListener('resize', scroll);
    window.visualViewport?.addEventListener('scroll', scroll);
    const toolbar = toolbarRef.current;
    const resize = toolbar ? new ResizeObserver(scroll) : null;
    if (toolbar) resize?.observe(toolbar);
    schedule(0);
    return () => {
      resize?.disconnect();
      clearTimeout(timer);
      document.removeEventListener('mouseup', mouse);
      document.removeEventListener('touchend', touch);
      document.removeEventListener('selectionchange', change);
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', scroll);
      window.visualViewport?.removeEventListener('resize', scroll);
      window.visualViewport?.removeEventListener('scroll', scroll);
    };
  }, [frameRef, bodyRef, toolbarRef, disabled, hasToolbar]);

  return {
    selection,
    clearSelection,
    pinSelection: (target: QuoteTarget) => {
      pinned.current = target;
      place(target);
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
  jump,
  highlights,
  messageId,
  onTerm,
  busy,
}: {
  parts: TextPart[];
  jump?: ExploreQuote;
  highlights: Highlight[];
  messageId?: string;
  onTerm: (quote: ExploreQuote, origin: HTMLButtonElement) => void;
  busy: boolean;
}) {
  const fullText = parts.map((part) => part.text).join('');
  const marked = highlights.flatMap(({ quote, status, sourceOffset }) => {
    const start = sourceOffset ?? (quote.length ? fullText.indexOf(quote) : -1);
    return start < 0 ? [] : [{ start, end: start + quote.length, digested: status === 'digested' }];
  });
  const flashStart = jump?.messageId === messageId ? jump?.sourceOffset : undefined;
  const flashEnd = (flashStart ?? 0) + (jump?.text.length ?? 0);
  const edgesToFlash = flashStart === undefined ? [] : [flashStart, flashEnd];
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
            ...edgesToFlash.filter((offset) => offset > start && offset < end),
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
          const flash = flashStart !== undefined && from >= flashStart && from < flashEnd;
          return matching.length || flash ? (
            <mark
              key={from}
              data-jump={flash || undefined}
              data-digested={matching.some((range) => range.digested)}
            >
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
            onClick={(event) => {
              if (!window.getSelection()?.toString().trim())
                onTerm({ text, messageId, sourceOffset: start }, event.currentTarget);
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
    <div className="explore-card explore-ancestor" data-role={role} data-relation={card.relation}>
      <button
        type="button"
        className="explore-return"
        aria-label={`返回${role === 'parent' ? '上层' : '上上层'}：${card.title}`}
        onClick={() => onActivate(card.id)}
      >
        <ArrowUp size={13} aria-hidden="true" />
        <span>{card.title}</span>
      </button>
    </div>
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
    highlights,
    onDraft,
    onSend,
    onRename,
    onDelete,
    onDiverge,
    onBranch,
    onSelection,
  } = props;
  const frame = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const toolbar = useRef<HTMLFormElement>(null);
  const { selection, clearSelection, pinSelection } = useSelectionToolbar(
    frame,
    body,
    toolbar,
    busy,
  );
  const [quoteDraft, setQuoteDraft] = useState<{
    quote: ExploreQuote;
    question: string;
    relation: QuoteRelation;
  }>();
  const sameQuote =
    selection?.quote.sourceOffset === quoteDraft?.quote.sourceOffset &&
    selection?.quote.text === quoteDraft?.quote.text &&
    selection?.quote.messageId === quoteDraft?.quote.messageId;
  const question = sameQuote ? (quoteDraft?.question ?? '') : '';
  const relation = sameQuote ? (quoteDraft?.relation ?? 'child') : 'child';
  const oversized = Array.from(selection?.quote.text ?? '').length > MAX_SOURCE_LENGTH;
  const count = card.messages.length;
  const lastCount = useRef(count);
  const reading = useRef<ReturnType<typeof trackReading>>(undefined);
  const resume = useRef(!props.jump && focusTarget !== 'composer' && !sending);
  useLayoutEffect(() => {
    if (!body.current) return;
    const tracker = trackReading(body.current, props.readingScope, card.id, resume.current);
    reading.current = tracker;
    return () => tracker?.close();
  }, [props.readingScope, card.id]);
  const formError =
    draft.length > MAX_QUESTION_LENGTH
      ? `问题最多 ${MAX_QUESTION_LENGTH.toLocaleString()} 个字符。请缩短后发送。`
      : composeError;

  useLayoutEffect(() => {
    if (focusTarget === 'composer') composer.current?.focus({ preventScroll: true });
    if (focusTarget === 'reading') heading.current?.focus({ preventScroll: true });
  }, [focusTarget]);
  useLayoutEffect(() => {
    if (body.current && count > lastCount.current) {
      body.current.scrollTop = body.current.scrollHeight;
      reading.current?.pause();
    }
    lastCount.current = count;
  }, [count]);

  const questions =
    card.relation === 'child' || card.relation === 'divergent'
      ? QUICK_QUESTIONS[card.relation]
      : [];
  const [flash, setFlash] = useState(props.jump);
  useLayoutEffect(() => {
    setFlash(props.jump);
  }, [props.jump]);
  useEffect(() => {
    if (!flash) return;
    // Removing the mark replaces its text node and can collapse an active long-press selection.
    function expire() {
      if (body.current && readSelection(body.current)) {
        document.addEventListener('selectionchange', expire);
        return;
      }
      setFlash(undefined);
    }
    const timer = window.setTimeout(expire, 2200);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', expire);
    };
  }, [flash]);
  useLayoutEffect(() => {
    if (!flash || !body.current) return;
    const mark = body.current.querySelector('mark[data-jump]');
    if (mark) {
      const container = body.current;
      container.scrollTop +=
        mark.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        container.clientHeight / 3;
    }
  }, [flash]);
  const source = props.cards.find((item) => item.id === card.sourceConversationId);
  const location = citationLocation(source, card);
  const sources = new Map<string | null, Highlight[]>();
  for (const highlight of highlights) {
    const ownSource = sources.get(highlight.messageId) ?? [];
    ownSource.push(highlight);
    sources.set(highlight.messageId, ownSource);
  }
  const imported = useMemo(
    () => (card.importText !== null ? textParts(card.importText, true) : null),
    [card.importText],
  );
  const outline = useMemo(
    () => (imported ? readingOutline(imported.map((part) => part.text).join('')) : []),
    [imported],
  );

  function onTerm(quote: ExploreQuote, origin: HTMLButtonElement) {
    setQuoteDraft(undefined);
    pinSelection({ quote, origin });
  }

  function changeQuoteDraft(nextQuestion: string, nextRelation: QuoteRelation) {
    if (!selection) return;
    pinSelection(selection);
    setQuoteDraft({ quote: selection.quote, question: nextQuestion, relation: nextRelation });
  }

  function closeQuote() {
    clearSelection();
    setQuoteDraft(undefined);
  }

  async function takeSelection(action: SelectionAction) {
    if (
      !selection ||
      busy ||
      oversized ||
      (action !== 'highlight' && question.length > MAX_QUESTION_LENGTH)
    )
      return;
    pinSelection(selection);
    if (await onSelection(action, selection.quote, action === 'highlight' ? undefined : question))
      closeQuote();
  }

  return (
    <article
      ref={frame}
      className="explore-card explore-card-active"
      data-no-panel-swipe=""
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

      <div
        className="explore-card-body"
        ref={body}
        tabIndex={imported ? 0 : undefined}
        role={imported ? 'region' : undefined}
        aria-label={imported ? '原文与对话' : undefined}
      >
        {card.anchor !== null && (
          <details className="explore-anchor" open>
            <summary>
              <Bookmark size={14} aria-hidden="true" />
              <span>锚点</span>
              <span className="explore-anchor-preview">{card.anchor}</span>
            </summary>
            {source &&
              (card.sourceMessageId || card.sourceOffset !== undefined || source.importText) && (
                <button
                  type="button"
                  className="explore-citation"
                  onClick={() =>
                    props.onJump(source.id, {
                      text: card.anchor!,
                      messageId: card.sourceMessageId ?? undefined,
                      sourceOffset: card.sourceOffset,
                    })
                  }
                >
                  <CornerUpLeft size={14} aria-hidden="true" /> 回到原文 · {source.title}
                  {location && ' · ' + location}
                </button>
              )}
            <blockquote>{card.anchor}</blockquote>
          </details>
        )}
        {imported && (
          <section className="explore-entry explore-reading">
            <h3>
              <FileText size={15} aria-hidden="true" /> 文献原文 ·{' '}
              {Array.from(card.importText ?? '').length.toLocaleString()} 字 · 选中文字自由提问
            </h3>
            <SourceText
              jump={flash}
              parts={imported}
              highlights={sources.get(null) ?? []}
              onTerm={onTerm}
              busy={busy}
            />
            <div className="explore-turn-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onSelection('highlight', { text: firstSentence(imported), sourceOffset: 0 })
                }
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
                jump={flash}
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
                        sourceOffset: 0,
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
        {!count && !sending && (!imported || questions.length > 0) && (
          <div className="explore-card-guide">
            <p>
              {questions.length
                ? '自由输入问题，或点击快捷提问加入草稿。'
                : card.anchor !== null
                  ? '围绕引用提出自己的问题。'
                  : card.relation === 'branch'
                    ? '已从选中的回复分支，可以在这里继续提问。'
                    : '输入问题，开始探索。'}
            </p>
            {questions.length > 0 && (
              <div className="explore-starters" role="group" aria-label="快捷提问">
                {questions.map((question) => (
                  <button
                    type="button"
                    key={question}
                    disabled={
                      draft.length + (draft ? 1 : 0) + question.length > MAX_QUESTION_LENGTH
                    }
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
          {outline.length > 0 && (
            <ReadingOutline
              entries={outline}
              onJump={({ text, sourceOffset }) => {
                setFlash({ text, sourceOffset });
                body.current?.focus({ preventScroll: true });
              }}
            />
          )}
          <textarea
            ref={composer}
            rows={1}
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

      {selection && (
        <form
          ref={toolbar}
          className="explore-selection"
          aria-label="划词提问"
          style={
            {
              '--explore-selection-x': `${selection.left}px`,
              '--explore-selection-y': `${selection.top}px`,
            } as CSSProperties
          }
          onFocus={() => pinSelection(selection)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              closeQuote();
              if (selection.origin instanceof HTMLElement)
                selection.origin.focus({ preventScroll: true });
              else heading.current?.focus({ preventScroll: true });
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void takeSelection(relation);
          }}
        >
          <div className="explore-selection-actions">
            <button
              type="button"
              aria-pressed={relation === 'child'}
              onClick={() => changeQuoteDraft(question, 'child')}
            >
              <ArrowUpRight size={15} aria-hidden="true" /> 深挖
            </button>
            <button
              type="button"
              aria-pressed={relation === 'divergent'}
              onClick={() => changeQuoteDraft(question, 'divergent')}
            >
              <ArrowRight size={15} aria-hidden="true" /> 发散
            </button>
            <button
              type="button"
              disabled={busy || oversized}
              onClick={() => void takeSelection('highlight')}
            >
              <Bookmark size={15} aria-hidden="true" /> 待消化
            </button>
            <button type="button" aria-label="关闭划词提问" onClick={closeQuote}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="explore-selection-quote">{selection.quote.text}</div>
          {question.length > MAX_QUESTION_LENGTH && (
            <p role="alert">问题超过 {MAX_QUESTION_LENGTH} 个字符，请缩短后发送。</p>
          )}
          {oversized ? (
            <p role="status">选区超过 {MAX_SOURCE_LENGTH.toLocaleString()} 个字符，请缩小范围。</p>
          ) : (
            <div className="explore-selection-compose">
              <input
                aria-label="选区问题"
                placeholder="围绕这段内容提问"
                value={question}
                onChange={(event) => changeQuoteDraft(event.target.value, relation)}
              />
              <button
                type="submit"
                className="explore-primary"
                disabled={busy || question.length > MAX_QUESTION_LENGTH}
              >
                开卡提问
              </button>
            </div>
          )}
        </form>
      )}
    </article>
  );
}

export function ExploreCardStage(props: StageProps & { emptyMessage?: ReactNode }) {
  const { active, cards, onActivate, onCreate, onImport, busy, emptyMessage } = props;
  const touchStart = useRef<{ x: number; y: number; at: number; id: number } | null>(null);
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

  function startSwipe(event: TouchEvent) {
    touchStart.current = null;
    if (event.touches.length !== 1 || !window.getSelection()?.isCollapsed) return;
    if (
      !(event.target instanceof Element) ||
      !event.target.closest('.explore-card-active') ||
      event.target.closest(
        'button, input, textarea, summary, .explore-composer, .explore-selection',
      )
    )
      return;
    const touch = event.touches[0];
    touchStart.current = {
      x: touch.clientX,
      y: touch.clientY,
      at: event.timeStamp,
      id: touch.identifier,
    };
  }

  function finishSwipe(event: TouchEvent) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || event.timeStamp - start.at > 480 || !window.getSelection()?.isCollapsed) return;
    const touch = Array.from(event.changedTouches).find(
      ({ identifier }) => identifier === start.id,
    );
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 54 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const sibling = dx > 0 ? previous : next;
    if (sibling) onActivate(sibling.id);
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

      <div
        className="explore-deck"
        data-depth={grandparent ? 2 : parent ? 1 : 0}
        onTouchStart={startSwipe}
        onTouchEnd={finishSwipe}
        onTouchCancel={() => {
          touchStart.current = null;
        }}
      >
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

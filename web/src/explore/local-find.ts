import { RELATION_LABELS, type Conversation, type Highlight } from './explore-types.ts';

export const FIND_LIMIT = 128;
export function tooLongToFind(query: string) {
  return (
    query.length > FIND_LIMIT &&
    (query.length > 2 * FIND_LIMIT || Array.from(query).length > FIND_LIMIT)
  );
}
export type FindLocation = Pick<Highlight, 'quote' | 'messageId' | 'sourceOffset'>;
type Source = {
  label: string;
  text: string;
  messageId?: string | null;
  context?: { text: string; offset: number };
};
type Entry = {
  key: string;
  cardId: string;
  title: string;
  kind: string;
  sources: Source[];
  highlight?: Highlight;
  unavailable?: boolean;
};

// Match the rendered UTF-16 offsets used by locateQuote and ExploreCardStage.
function visible(text: string) {
  return text.replace(/\[\[([^\[\]\r\n]+)\]\]/gu, '$1');
}

// Built only while the rail search is open, for the current snapshot and tab.
// The API caps each snapshot at 96 cards, 256 excerpts and 6 MiB of content.
export function findEntries(
  cards: Conversation[],
  highlights: Highlight[],
  tab: 'tree' | 'digest',
): Entry[] {
  if (tab === 'digest') {
    const known = new Map(cards.map((card) => [card.id, card]));
    // Context helps distinguish repeated excerpts, but is never searched as part of a quote.
    const rendered = new Map<string, string>();
    function origin(card: Conversation | undefined, { messageId, sourceOffset, quote }: Highlight) {
      if (!card || sourceOffset === undefined || sourceOffset < 0) return;
      const key = card.id + ':' + (messageId ?? '');
      let text = rendered.get(key);
      if (text === undefined) {
        const message = messageId ? card.messages.find((item) => item.id === messageId) : undefined;
        const raw = messageId ? message?.text : card.importText;
        if (!raw) return;
        text = message?.role === 'user' ? raw : visible(raw);
        rendered.set(key, text);
      }
      if (text.startsWith(quote, sourceOffset)) return { text, offset: sourceOffset };
    }
    return [...highlights]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((highlight) => {
        const card = known.get(highlight.conversationId);
        return {
          key: highlight.id,
          cardId: highlight.conversationId,
          title: card?.title ?? '来源卡片已移除',
          unavailable: !card,
          kind: highlight.status === 'pending' ? '待消化' : '已消化',
          sources: [{ label: '摘录', text: highlight.quote, context: origin(card, highlight) }],
          highlight,
        };
      });
  }
  return cards.map((card) => {
    const sources: Source[] = [];
    if (card.anchor) sources.push({ label: '引用', text: card.anchor });
    if (card.importText)
      sources.push({ label: '原文', text: visible(card.importText), messageId: null });
    for (let i = card.messages.length - 1; i >= 0; i--) {
      const message = card.messages[i];
      const user = message.role === 'user';
      sources.push({
        label: user ? '提问' : '回答',
        text: user ? message.text : visible(message.text),
        messageId: message.id,
      });
    }
    return {
      key: card.id,
      cardId: card.id,
      title: card.title,
      kind: RELATION_LABELS[card.relation],
      sources,
    };
  });
}

function excerpt(text: string, match?: RegExpExecArray | null, offset = 0) {
  const start = offset + (match?.index ?? 0);
  const end = start + (match?.[0].length ?? 0);
  let left = Math.max(0, start - 14);
  let right = Math.min(text.length, end + (match ? 22 : 36));
  // Keep both halves of a supplementary character at the snippet boundaries.
  if (left && /[\uDC00-\uDFFF]/.test(text[left])) left--;
  if (right < text.length && /[\uDC00-\uDFFF]/.test(text[right])) right++;
  return {
    before: (left ? '…' : '') + text.slice(left, start),
    match: match?.[0] ?? '',
    after: text.slice(end, right) + (right < text.length ? '…' : ''),
  };
}

export type FindResult = {
  key: string;
  cardId: string;
  kind: string;
  number: number;
  title: ReturnType<typeof excerpt>;
  context?: ReturnType<typeof excerpt>;
  label?: string;
  jump?: FindLocation;
  unavailable?: boolean;
};

export function findRecords(entries: Entry[], query: string): FindResult[] {
  const term = query.trim();
  if (!term || tooLongToFind(term)) return [];
  // Literal Unicode matching. RegExp indices always refer to the unmodified text.
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const results: FindResult[] = [];
  for (const [index, entry] of entries.entries()) {
    const title = entry.unavailable ? null : pattern.exec(entry.title);
    let source = entry.sources[0];
    let match: RegExpExecArray | null = null;
    if (!title) {
      for (const candidate of entry.sources) {
        match = pattern.exec(candidate.text);
        if (match) {
          source = candidate;
          break;
        }
      }
      if (!match) continue;
    }
    let jump: FindLocation | undefined = entry.highlight;
    if (match && source.messageId !== undefined) {
      jump = { quote: match[0], messageId: source.messageId, sourceOffset: match.index };
    }
    results.push({
      key: entry.key,
      cardId: entry.cardId,
      kind: entry.kind,
      number: index + 1,
      title: excerpt(entry.title, title),
      context:
        source && excerpt(source.context?.text ?? source.text, match, source.context?.offset),
      label: source?.label,
      jump,
      unavailable: entry.unavailable,
    });
  }
  return results;
}

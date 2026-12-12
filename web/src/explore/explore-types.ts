export type Relation = 'root' | 'child' | 'divergent' | 'branch';

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
};

export type Conversation = {
  id: string;
  relation: Relation;
  parentId: string | null;
  sourceConversationId: string | null;
  sourceOffset?: number;
  sourceMessageId: string | null;
  title: string;
  anchor: string | null;
  importText: string | null;
  messages: Message[];
  createdAt: string;
  updatedAt: string;
};

export type Highlight = {
  id: string;
  revision?: number;
  conversationId: string;
  messageId: string | null;
  sourceOffset?: number;
  quote: string;
  status: 'pending' | 'digested';
  createdAt: string;
};

export type MindNode = {
  id: string;
  highlightId: string;
  label: string;
  explanation: string;
  createdAt: string;
};

export type ExploreSnapshot = {
  conversations: Conversation[];
  highlights: Highlight[];
  mindNodes: MindNode[];
};

export type CreateConversation = {
  relation: Relation;
  title?: string;
  sourceConversationId?: string;
  sourceOffset?: number;
  sourceMessageId?: string;
  anchor?: string;
  importText?: string;
  mindNodeId?: string;
};

export type ExploreQuote = { text: string; messageId?: string; sourceOffset?: number };
export type ExploreByok = { baseUrl: string; apiKey: string; model: string };
export type FeynmanResult = {
  passed: boolean;
  feedback: string;
  highlight: Highlight;
  node: MindNode | null;
};

export type MindUniverseCanvasProps = {
  nodes: MindNode[];
  highlightedNodeId?: string;
  onOpenAnchor: (node: MindNode) => void;
  onClose: () => void;
};

export type FeynmanModalProps = {
  highlight: Highlight;
  verify: (explanation: string, signal?: AbortSignal) => Promise<FeynmanResult>;
  onVerified: (result: FeynmanResult) => void;
  onClose: () => void;
};

export const RELATION_LABELS: Record<Relation, string> = {
  root: '根卡片',
  child: '子卡片',
  divergent: '关联卡片',
  branch: '分支卡片',
};

export const MAX_SOURCE_LENGTH = 24_000;
export const MAX_QUESTION_LENGTH = 8_000;

export function displayTitle(text: string, fallback: string) {
  const normalized = text.trim().replace(/\s+/gu, ' ');
  const chars = Array.from(normalized);
  return chars.length > 32 ? chars.slice(0, 32).join('') + '…' : normalized || fallback;
}

function visibleSource(card: Conversation, quote: Pick<ExploreQuote, 'messageId'>) {
  const message = quote.messageId ? card.messages.find((m) => m.id === quote.messageId) : null;
  const raw = quote.messageId ? message?.text : card.importText;
  if (!raw) return;
  return message?.role === 'user' ? raw : raw.replace(/\[\[([^\[\]\r\n]+)\]\]/gu, '$1');
}

export function citationLocation(source: Conversation | undefined, card: Conversation) {
  if (!source || card.sourceOffset === undefined) return '';
  const visible = visibleSource(source, { messageId: card.sourceMessageId ?? undefined });
  if (!visible) return '';
  const prefix = visible.slice(0, card.sourceOffset).split(/\r\n?|\n/);
  return `第${prefix.length}行 · 第${Array.from(prefix.at(-1)!).length + 1}字`;
}

export function locateQuote(card: Conversation, quote: ExploreQuote) {
  const visible = visibleSource(card, quote);
  if (!visible || !quote.text) return;
  const start = quote.sourceOffset ?? visible.indexOf(quote.text);
  if (start < 0 || !visible.startsWith(quote.text, start)) return;
  // A legacy quote without a position must never silently jump to the wrong occurrence.
  if (quote.sourceOffset === undefined && visible.indexOf(quote.text, start + 1) >= 0) return;
  return { ...quote, sourceOffset: start };
}

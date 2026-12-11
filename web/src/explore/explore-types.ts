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
  conversationId: string;
  messageId: string | null;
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
  sourceMessageId?: string;
  anchor?: string;
  importText?: string;
  mindNodeId?: string;
};

export type ExploreQuote = { text: string; messageId?: string };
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

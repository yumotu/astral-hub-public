import {
  displayTitle,
  RELATION_LABELS,
  type Conversation,
  type Highlight,
} from './explore-types.ts';

function literal(text: string) {
  // Keep imported Markdown, HTML and nested code fences inert and lossless.
  const length = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length + 1), 3);
  const fence = '`'.repeat(length);
  return [fence + 'text', text, fence].join('\n');
}

export function collectionMarkdown(cards: Conversation[], highlights: Highlight[]) {
  const numbers = new Map(cards.map((card, i) => [card.id, i + 1]));
  const lines = ['# 探索笔记'];
  for (const [index, card] of cards.entries()) {
    const source = card.sourceConversationId && numbers.get(card.sourceConversationId);
    const title = card.title.replace(/\s+/gu, ' ').replace(/[\\`*_{}[\]()<>#!|&~]/gu, '\\$&');
    lines.push(
      `## ${index + 1}. ${title}`,
      RELATION_LABELS[card.relation] +
        (source ? ` · 来源 #${source}` : card.sourceConversationId ? ' · 来源未选中' : ''),
    );
    if (card.anchor) lines.push('### 引用', literal(card.anchor));
    if (card.importText) lines.push('### 原文', literal(card.importText));
    for (const message of card.messages) {
      lines.push(message.role === 'user' ? '### 提问' : '### 回答', literal(message.text));
    }
    const excerpts = highlights.filter((item) => item.conversationId === card.id);
    if (excerpts.length) lines.push('### 摘录', ...excerpts.map((item) => literal(item.quote)));
  }
  return lines.join('\n\n') + '\n';
}

// Only the selected IDs establish provenance. Titles may be copied from the private source.
function excerptGroups(
  cards: Pick<Conversation, 'id'>[],
  highlights: Pick<Highlight, 'conversationId' | 'quote'>[],
) {
  const byCard = new Map(cards.map(({ id }) => [id, [] as string[]]));
  for (const item of highlights) {
    const group = byCard.get(item.conversationId);
    if (group && typeof item.quote === 'string' && item.quote.trim()) group.push(item.quote);
  }
  return Array.from(byCard.values()).filter((group) => group.length);
}

function excerptMarkdown(groups: string[][]) {
  if (!groups.length) return '';
  const lines = ['# 探索摘录'];
  for (const [index, quotes] of groups.entries()) {
    lines.push('## 卡片 ' + (index + 1), ...quotes.map(literal));
  }
  return lines.join('\n\n') + '\n';
}

export function prepareCollectionExport(
  cards: Conversation[],
  highlights: Highlight[],
  excerptsOnly: boolean,
) {
  const groups = excerptsOnly ? excerptGroups(cards, highlights) : undefined;
  // Render large sources only on demand, once per selection and mode.
  let text: string | undefined;
  return {
    filename: excerptsOnly ? '探索摘录.md' : '探索笔记.md',
    cardCount: groups?.length ?? cards.length,
    excerptCount: groups?.reduce((count, group) => count + group.length, 0),
    markdown() {
      if (!cards.length) return '';
      return (text ??= groups ? excerptMarkdown(groups) : collectionMarkdown(cards, highlights));
    },
  };
}

export function suggestedInsight(cards: Conversation[], highlights: Highlight[]) {
  return cards
    .map((card) => {
      const excerpts = highlights.filter((item) => item.conversationId === card.id);
      return excerpts.length
        ? excerpts.map((item) => item.quote).join('\n')
        : ([...card.messages].reverse().find((message) => message.role === 'assistant')?.text ??
            card.anchor ??
            card.importText ??
            card.messages.at(-1)?.text);
    })
    .filter(Boolean)
    .join('\n\n');
}

// Stable across refreshes and ambiguous network failures. The server scopes both ids by owner.
async function collectionId(kind: string, ids: string[], content: string, retryOf?: string) {
  const bytes = new TextEncoder().encode(JSON.stringify(['explore', kind, ids, content, retryOf]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export type Destination = 'memory' | 'lesson';
export type Receipt = { status: 'saved' | 'generating' | 'ready' | 'error'; id: string };
export type CollectionRequest = <T>(path: string, body?: object) => Promise<T>;
export class CollectionConflict extends Error {}

export async function syncInsight(
  request: CollectionRequest,
  destination: Destination,
  cards: Conversation[],
  insight: string,
  retryOf?: string,
  checkId?: string,
): Promise<Receipt> {
  const content = insight.trim();
  if (!cards.length || content.length < (destination === 'memory' ? 1 : 2) || content.length > 2000)
    throw new Error('请核对所选卡片与洞见长度。');
  const id = await collectionId(destination, cards.map(({ id }) => id).sort(), content, retryOf);
  if (destination === 'memory') {
    const input = {
      id,
      key: `探索 · ${displayTitle(content, '洞见')} · ${id.slice(0, 8)}`,
      content,
      kind: 'inference',
    };
    type Output = { memory: typeof input };
    let result: Output;
    try {
      result = await request<Output>('/memory', input);
    } catch (error) {
      if (!(error instanceof CollectionConflict)) throw error;
      result = await request<Output>('/memory/' + id);
    }
    const saved = result?.memory;
    if (
      saved?.id !== id ||
      saved.content !== content ||
      saved.key !== input.key ||
      saved.kind !== input.kind
    )
      throw new Error('记忆与本次洞见不一致，请在记忆页核对。');
    return { id, status: 'saved' };
  }
  const input = {
    id,
    source: 'explore',
    topic: content,
    level: 'intermediate',
    choiceCount: 1,
    shortCount: 1,
    background: true,
  };
  type LessonOutput = { lesson: typeof input & { status: 'generating' | 'ready' | 'error' } };
  let result: LessonOutput;
  if (checkId) {
    if (id !== checkId) throw new Error('选区或洞见已变化，请重新核对。');
    result = await request<LessonOutput>('/learning/lessons/' + id);
  } else {
    try {
      result = await request<LessonOutput>('/learning/lessons', input);
    } catch (error) {
      if (!(error instanceof CollectionConflict)) throw error;
      result = await request<LessonOutput>('/learning/lessons/' + id);
    }
  }
  const lesson = result?.lesson;
  if (
    lesson?.id !== id ||
    lesson.source !== 'explore' ||
    lesson.topic !== content ||
    lesson.level !== input.level ||
    lesson.choiceCount !== input.choiceCount ||
    lesson.shortCount !== input.shortCount ||
    !['ready', 'error', 'generating'].includes(lesson.status)
  )
    throw new Error('学习记录与本次请求不一致，请在学习页核对。');
  return { id, status: lesson.status };
}

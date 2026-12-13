import type { conversationState } from './pa-agentcore';

export type TranscriptPart = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
};
export type TranscriptMatch = {
  id: string;
  role: TranscriptPart['role'];
  start: number;
  end: number;
};
export type FindHit = TranscriptMatch & {
  before: string;
  match: string;
  after: string;
  createdAt: string;
};

// Search the text in PA bubbles. Tool traces, hidden reasoning, attachment
// metadata and content from other workspace tabs never enter the index.
export function transcriptParts(
  conversation: ReturnType<typeof conversationState> | null,
  notes: readonly TranscriptPart[],
) {
  if (!conversation) return notes;
  const parts: TranscriptPart[] = [];
  for (const { turn } of conversation.turns) {
    const { id, input, output, createdAt } = turn;
    if (input) parts.push({ id, role: 'user', text: input, createdAt });
    if (output) parts.push({ id, role: 'assistant', text: output, createdAt });
  }
  for (const task of conversation.remainingTasks) {
    if (task.input)
      parts.push({ id: task.id, role: 'user', text: task.input, createdAt: task.createdAt });
  }
  for (const row of conversation.sendingRows) {
    if (row.payload.input)
      parts.push({
        id: row.payload.id,
        role: 'user',
        text: row.payload.input,
        createdAt: row.createdAt,
      });
  }
  return parts;
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
const graphemes =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

// A normalized hit can map to more or fewer UTF-16 units than the source.
// Only walk graphemes for a match that cannot be sliced directly.
function originalRange(text: string, needle: string, offset: number) {
  const end = offset + needle.length;
  if (
    normalize(text.slice(offset, end)) === needle &&
    normalize(text.slice(0, offset)).length === offset
  )
    return { start: offset, end };
  let start = -1;
  let pos = 0,
    index = 0;
  const source = graphemes ? graphemes.segment(text) : text;
  for (const cluster of source) {
    const fragment = typeof cluster === 'string' ? cluster : cluster.segment;
    pos += normalize(fragment).length;
    if (start === -1 && pos > offset) start = index;
    index += fragment.length;
    if (pos >= end) return { start, end: index };
  }
  return null;
}

export function findTranscript(parts: readonly TranscriptPart[], query: string, limit = 30) {
  const needle = normalize(query.trim());
  const hits: FindHit[] = [];
  let total = 0;
  if (!needle) return { hits, total };
  for (let i = parts.length - 1; i >= 0; i--) {
    const { id, role, createdAt, text } = parts[i];
    const index = normalize(text).indexOf(needle);
    if (index < 0) continue;
    total++;
    if (hits.length >= limit) continue;
    const range = originalRange(text, needle, index);
    if (!range) continue;
    const { start, end } = range;
    // Clip the excerpt only. Keep the original offsets for the actual message.
    const leading = Array.from(text.slice(Math.max(0, start - 52), start));
    const trailing = Array.from(text.slice(end, end + 100));
    hits.push({
      id,
      role,
      createdAt,
      start,
      end,
      before: (leading.length > 24 ? '…' : '') + leading.slice(-24).join(''),
      match: text.slice(start, end),
      after: trailing.slice(0, 48).join('') + (trailing.length > 48 ? '…' : ''),
    });
  }
  return { hits, total };
}

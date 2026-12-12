import { assistantCopyText } from '../../shared/assistant-artifacts.mjs';
import type { PiTurn } from './types';

export type PiMessageEntry = {
  turn: Pick<PiTurn, 'id' | 'input' | 'output' | 'timeline'>;
  task?: { parentId: string | null } | null;
};

export type PiMessageHit = { id: string; role: 'user' | 'assistant'; block: number };

export function foldMessageText(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

// One result per question or reply. Follow PiTimeline's text blocks in display
// order, never the aggregate output when a timeline replaces it.
export function findPiMessages(entries: PiMessageEntry[], query: string): PiMessageHit[] {
  if (!query) return [];
  const needle = foldMessageText(query).trim();
  const hits: PiMessageHit[] = [];
  if (!needle) return hits;
  for (const { turn, task } of entries) {
    if (task?.parentId) continue;
    if (foldMessageText(turn.input).includes(needle))
      hits.push({ id: turn.id, role: 'user', block: 0 });
    const blocks = turn.timeline?.length
      ? turn.timeline.flatMap((item) => (item.kind === 'text' ? [item.text] : []))
      : [turn.output];
    const block = blocks.findIndex((text) => {
      const body = text.includes(':::writing') ? assistantCopyText(text) : text;
      return foldMessageText(body).includes(needle);
    });
    if (block >= 0) hits.push({ id: turn.id, role: 'assistant', block });
  }
  return hits;
}

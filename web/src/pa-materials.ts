import type { PiTurn } from './types.ts';
import type { ChatFile } from './chat-file-transport.ts';
import type { PiHistory } from './pi-history.ts';
import { findTranscript, type FindHit } from './pa-transcript.ts';

type Minute = ReturnType<typeof materialIndex>['minutes'][number];
export type MaterialSearch = { group: 'notes' | 'pins'; query: string; id: string };
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
export function filterMinutes(rows: Minute[], search: string) {
  const tokens = fold(search).trim().split(/\s+/u).filter(Boolean);
  if (!tokens.length) return rows;
  return rows.filter((m) => {
    const haystack = fold(m.question + '\n' + m.excerpt);
    return tokens.every((s) => haystack.includes(s));
  });
}

// Only the drawer can jump to an exact passage. Keep scheduling, bookmarks
// and stored drafts based on the original minute, never the search snippet.
export function searchMaterialText(
  rows: readonly Minute[],
  turns: readonly PiTurn[],
  search: string,
): { minute: Minute; hit?: FindHit }[] {
  const words = fold(search).split(/\s+/u).filter(Boolean);
  if (!words.length) return rows.map((minute) => ({ minute }));
  const sources = new Map(turns.map((turn) => [turn.id, turn]));
  const results: { minute: Minute; hit?: FindHit }[] = [];
  for (const minute of rows) {
    const source = sources.get(minute.id);
    if (!source) continue;
    const question = fold(source.input ?? '');
    const inAnswer = words.filter((word) => !question.includes(word));
    const role = inAnswer.length ? 'assistant' : 'user';
    const text = (inAnswer.length ? source.output : source.input) ?? '';
    if (inAnswer.length) {
      const answer = fold(text);
      if (!inAnswer.every((word) => answer.includes(word))) continue;
    }
    const { hits } = findTranscript(
      [{ id: minute.id, role, text, createdAt: minute.createdAt }],
      inAnswer[0] ?? words[0],
      1,
    );
    if (hits[0]) results.push({ minute, hit: hits[0] });
  }
  return results;
}

// Follow only the server's cursor. A task snapshot can already include a
// pinned turn without making the intervening history locally available.
export async function findPinnedPages(
  initial: PiHistory,
  ids: readonly string[],
  signal: AbortSignal,
  read: (page: PiHistory, signal: AbortSignal) => Promise<PiHistory | undefined>,
  onPage?: (page: number) => void,
) {
  const remaining = new Set(ids);
  let page = initial;
  for (let count = 0; ; count++) {
    if (signal.aborted) return 'stopped';
    for (const t of page.turns) remaining.delete(t.id);
    if (!remaining.size) return 'found';
    if (page.before === null) return 'end';
    if (count >= 5) return 'limit';
    onPage?.(count + 1);
    const next = await read(page, signal);
    if (signal.aborted) return 'stopped';
    if (!next || page.before === next.before) return 'failed';
    page = next;
  }
}

export function materialIndex(turns: readonly PiTurn[]) {
  const attachments = new Map<string, { file: ChatFile; turn: string }>();
  for (const t of turns) {
    for (const item of [
      ...(t.attachments ?? []),
      ...(t.supplements ?? []).flatMap((s) => s.attachments ?? []),
      ...(t.artifacts ?? []),
    ]) {
      if (!item.id || !item.name) continue;
      attachments.set([item.source ?? 'server', item.id].join(':'), { file: item, turn: t.id });
    }
  }
  // Extract the user's actual question and a sentence verbatim. A partial
  // streamed task or an internal tool record cannot become a final answer.
  const minutes = turns
    .filter((t) => t.input?.trim() || t.output?.trim())
    .map((t) => {
      const sentences = (t.output ?? '')
        .trim()
        // Only break ASCII punctuation at a word boundary. Versions, URLs
        // (including their query string) and decimals must stay intact.
        .split(/(?<=[。！？])\s*|(?<=[.!?])\s+|\n+/u)
        .filter((s) => s.trim());
      const line =
        sentences.find((s) => /决定|结论|确认|下一步|计划|建议|截止|需要/.test(s)) ?? sentences[0];
      return {
        id: t.id,
        question: t.input?.trim() || '附件消息',
        excerpt: line?.trim() ?? '',
        createdAt: t.createdAt,
      };
    })
    .reverse();
  return { files: [...attachments.values()].reverse(), minutes };
}

function storedPins(storage: Pick<Storage, 'getItem'>, key: string): string[] {
  const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]');
  if (!Array.isArray(parsed) || parsed.some((i) => typeof i !== 'string' || !i || i.length > 200))
    throw new Error('无法读取已有备忘标记');
  return [...new Set<string>(parsed)];
}
export function readPins(storage: Pick<Storage, 'getItem'>, key: string): string[] {
  try {
    return storedPins(storage, key).slice(0, 100);
  } catch {
    return [];
  }
}
export function markPin(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string,
  id: string,
  pinned: boolean,
) {
  const list = storedPins(storage, key).filter((v) => v !== id);
  if (pinned) list.unshift(id);
  if (list.length > 100) throw new Error('本次对话已标记 100 条，请先移除一条。');
  storage.setItem(key, JSON.stringify(list));
  return list;
}

// A different tab may have pinned other turns since the confirmation opened.
export function removeUnavailablePins(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string,
  confirmed: readonly string[],
) {
  const removed = new Set(confirmed);
  const list = storedPins(storage, key).filter((id) => !removed.has(id));
  storage.setItem(key, JSON.stringify(list));
  return list;
}

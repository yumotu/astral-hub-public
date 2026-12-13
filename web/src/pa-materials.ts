import type { PiTurn } from './types.ts';
import type { ChatFile } from './chat-file-transport.ts';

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

export function readPins(storage: Pick<Storage, 'getItem'>, key: string): string[] {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((i) => typeof i === 'string' && i.length <= 200 && i))].slice(
      0,
      100,
    );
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
  const list = readPins(storage, key).filter((v) => v !== id);
  if (pinned) list.unshift(id);
  if (list.length > 100) throw new Error('本次对话已标记 100 条，请先移除一条。');
  storage.setItem(key, JSON.stringify(list));
  return list;
}

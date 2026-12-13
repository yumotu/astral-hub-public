import type { PiTurn } from './types.ts';

type Source = Pick<PiTurn, 'id' | 'createdAt' | 'input' | 'output'>;
export type Excerpt = {
  key: string;
  source: Source;
  role: 'question' | 'answer';
  text: string;
};
export type ExcerptSelection = Map<string, Excerpt>;

const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function excerptLabel(turn: Source, position: number) {
  const at = Date.parse(turn.createdAt);
  return '第 ' + position + ' 轮' + (Number.isFinite(at) ? ' · ' + clock.format(at) : '');
}

// Split only expanded or selected turns. Keep decimal points, links, quotes and
// repeated sentences intact. Equal strings at two different offsets are distinct.
export function turnExcerpts(turn: Source) {
  const { id, input = '', output = '', createdAt } = turn;
  const source = { id, input, output, createdAt };
  const rows: Excerpt[] = [];
  function add(role: Excerpt['role'], start: number, raw: string) {
    const text = raw.trim();
    if (text) rows.push({ key: JSON.stringify([id, role, start]), role, text, source });
  }
  add('question', 0, input);
  let start = 0;
  for (const edge of output.matchAll(/(?:[。！？]+[”’」』】）》]*|[.!?](?=\s)|\r?\n)/gu)) {
    const end = edge.index + edge[0].length;
    add('answer', start, output.slice(start, end));
    start = end;
  }
  add('answer', start, output.slice(start));
  return rows;
}

// The loaded transcript supplies order and content. Never serialize the selection
// object itself, the turn IDs, or a partial note after a source disappeared.
export function composeExcerpts(turns: readonly Source[], picked: ReadonlyMap<string, Excerpt>) {
  const stale = new Set(picked.keys());
  const ids = new Set(Array.from(picked.values(), (e) => e.source.id));
  const groups: string[] = [];
  if (ids.size) {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { id } of turns) {
      if (!ids.has(id)) continue;
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
    turns.forEach((turn, index) => {
      if (!ids.has(turn.id) || duplicates.has(turn.id)) return;
      const lines: string[] = [];
      for (const { key, text, role, source } of turnExcerpts(turn)) {
        const before = picked.get(key);
        if (
          !before ||
          before.source.id !== turn.id ||
          before.text !== text ||
          before.source.input !== source.input ||
          before.source.output !== source.output ||
          before.source.createdAt !== source.createdAt
        )
          continue;
        stale.delete(key);
        lines.push((role === 'question' ? '问：' : '答：') + text);
      }
      if (lines.length)
        groups.push('【' + excerptLabel(turn, index + 1) + '】\n' + lines.join('\n'));
    });
  }
  return { stale, count: groups.length, text: stale.size ? '' : groups.join('\n\n') };
}

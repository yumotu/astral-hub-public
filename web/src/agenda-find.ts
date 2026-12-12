import type { AgendaItem } from './SuperAgentAgenda';

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim();

// One account snapshot, never a remote search. Keep distinct IDs even for identical titles.
export function findAgenda(items: AgendaItem[], query: string, openOnly: boolean, today: string) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const rank = (item: AgendaItem) => !item.date ? 1 : item.date >= today ? 0 : 2;
  return items.filter(item => {
    if (openOnly && item.done) return false;
    if (!words.length) return true;
    const searchable = normalize([item.title, item.notes, item.date, item.time].join(' '));
    return words.every(word => searchable.includes(word));
  }).sort((a, b) =>
    Number(a.done) - Number(b.done) || rank(a) - rank(b) ||
    (rank(a) === 2 ? -1 : 1) * (a.date ?? '').localeCompare(b.date ?? '') ||
    (a.time ?? '').localeCompare(b.time ?? '') ||
    a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id));
}

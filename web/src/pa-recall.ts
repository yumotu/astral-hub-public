// Match only text already projected in the current timeline, never source IDs or private record bodies.
export function findRecall<T extends { title: string; reason: string }>(
  items: T[],
  query: string,
): T[] {
  const fold = (value: string) => value.normalize('NFKC').toLowerCase();
  const terms = fold(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return items;
  return items.filter((item) => {
    const visible = fold(item.title + '\n' + item.reason);
    return terms.every((term) => visible.includes(term));
  });
}

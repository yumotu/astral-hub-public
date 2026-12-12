import type { CaptureItem } from '../../shared/capture-inbox.mjs';

export const captureFilters = [
  ['all', '全部'],
  ['unprocessed', '未处理'],
  ['pending', '待核对'],
  ['complete', '已完成'],
] as const;

export type CaptureFilter = (typeof captureFilters)[number][0];

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

// Index only the visible content, never opaque record, project or receipt IDs.
export function indexCaptures(items: CaptureItem[]) {
  return items.map((item) => ({
    item,
    status: item.receipt ? 'complete' : item.operation ? 'pending' : 'unprocessed',
    content: normalize(item.text + '\n' + (item.operation?.title || '')),
  }));
}

// Incoming shares have no saved record and intentionally never enter this selector.
// Preserve order and the original item (including its frozen retry operation).
export function filterCaptures(
  index: ReturnType<typeof indexCaptures>,
  query: string,
  filter: CaptureFilter,
  protectedIds: ReadonlySet<string>,
) {
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  const rows: { item: CaptureItem; retained: boolean }[] = [];
  let matches = 0;
  let pending = 0;
  for (const { item, status, content } of index) {
    if (status === 'pending') pending++;
    const matched = (filter === 'all' || status === filter) &&
      terms.every((term) => content.includes(term));
    if (matched) matches++;
    if (matched || protectedIds.has(item.id)) rows.push({ item, retained: !matched });
  }
  return { rows, matches, pending, active: filter !== 'all' || terms.length > 0 };
}

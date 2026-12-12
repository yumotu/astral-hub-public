import type { AgendaItem } from './SuperAgentAgenda';

export type AgendaDraft = Pick<AgendaItem, 'id' | 'kind' | 'title' | 'notes' | 'revision'> & {
  date: string;
  time: string;
  // The fields as originally opened, separate from the calendar's current month's list.
  original?: AgendaItem;
};

type Snapshot = { draft: AgendaDraft; day: string; view: 'calendar' | 'todos'; pending: boolean };
export type AgendaDrafts = Map<string, Snapshot>;

export function rememberAgenda(store: AgendaDrafts, snapshot: Snapshot) {
  const { draft, pending } = snapshot;
  const base = draft.original;
  const changed = base
    ? draft.title !== base.title || draft.notes !== base.notes ||
      draft.date !== (base.date ?? '') || draft.time !== (base.time ?? '')
    : draft.title.trim() || draft.notes.trim() || draft.time || draft.date !== (snapshot.view === 'calendar' ? snapshot.day : '');
  store.delete(draft.id);
  if (changed || pending) store.set(draft.id, snapshot);
}

export function resumeAgenda(store?: AgendaDrafts, id?: string) {
  if (!store) return;
  const saved = id ? store.get(id) : [...store.values()].at(-1);
  // A late response from the previous drawer must not clear this new editor.
  if (saved) return { ...saved, draft: { ...saved.draft } };
}

export function forgetAgenda(store: AgendaDrafts | undefined, draft: AgendaDraft | null) {
  if (draft && store?.get(draft.id)?.draft === draft) store.delete(draft.id);
}

export function itemDraft(item: AgendaItem): AgendaDraft {
  return {
    id: item.id, kind: item.kind, title: item.title, notes: item.notes, revision: item.revision,
    date: item.date ?? '', time: item.time ?? '', original: item,
  };
}

export function agendaFields(draft: AgendaDraft) {
  return {
    title: draft.title.trim(),
    date: draft.date || null,
    time: draft.date && draft.time || null,
    notes: draft.notes.trim(),
  };
}

export function matchesDraft(draft: AgendaDraft, item?: AgendaItem): item is AgendaItem {
  return !!item && item.id === draft.id && item.kind === draft.kind &&
    Number.isSafeInteger(item.revision) && item.revision > 0 && item.revision >= draft.revision;
}

// Only a user decision can rebase an edit. Unchanged fields follow the server;
// saving the resulting form still needs a separate click with the current revision.
export function mergeAgendaDraft(draft: AgendaDraft, latest: AgendaItem): AgendaDraft {
  const original = draft.original;
  if (!original || !matchesDraft(draft, latest)) throw new Error('无法核对原日程，请重新读取。');
  const next = itemDraft(latest);
  const fields = agendaFields(draft);
  if (fields.title !== original.title) next.title = draft.title;
  if (fields.notes !== original.notes) next.notes = draft.notes;
  if (fields.date !== original.date) next.date = draft.date;
  if (fields.time !== original.time) {
    next.time = draft.time;
    if (next.time && !next.date) next.date = draft.date;
  }
  if (!next.date) next.time = '';
  return next;
}

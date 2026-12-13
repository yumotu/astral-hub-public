import type { AgendaItem } from './SuperAgentAgenda';
import { focusMemo, displayNotes } from '../../shared/pa-focus-time.mjs';

export type AgendaDraft = Pick<AgendaItem, 'id' | 'kind' | 'title' | 'notes' | 'revision'> & {
  date: string;
  time: string;
  // The fields as originally opened, separate from the calendar's current month's list.
  original?: AgendaItem;
};

type Snapshot = { draft: AgendaDraft; day: string; view: 'calendar' | 'todos'; pending: boolean; parked?: boolean };

export class AgendaDrafts {
  readonly entries = new Map<string, Snapshot>();
  private readonly writing = new Set<string>();
  private readonly listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  status = () => !this.entries.size ? '' :
    [...this.entries.values()].some(item => item.pending) ? '待核对' : '草稿';
  parked = () => [...this.entries.values()].find(item => item.parked);
  isWriting = (id: string) => this.writing.has(id);
  beginWrite(id: string) {
    if (this.writing.has(id)) return;
    this.writing.add(id);
    this.notify();
    return () => {
      this.writing.delete(id);
      this.notify();
    };
  }
  notify() { this.listeners.forEach(fn => fn()); }
}

export function rememberAgenda(store: AgendaDrafts, snapshot: Snapshot) {
  const { draft, pending } = snapshot;
  const base = draft.original;
  const changed = base
    ? draft.title !== base.title || draft.notes !== base.notes ||
      draft.date !== (base.date ?? '') || draft.time !== (base.time ?? '')
    : draft.title.trim() || draft.notes.trim() || draft.time || draft.date !== (snapshot.view === 'calendar' ? snapshot.day : '');
  store.entries.delete(draft.id);
  if (changed || pending) store.entries.set(draft.id, snapshot);
  store.notify();
}

export function resumeAgenda(store?: AgendaDrafts, id?: string) {
  if (!store) return;
  const saved = id ? store.entries.get(id) : [...store.entries.values()].reverse().find(item => !item.parked);
  // A late response from the previous drawer must not clear this new editor.
  if (saved) return { ...saved, draft: { ...saved.draft } };
}

// List rows can predate a write that was started in another drawer. A pending
// receipt needs a new read even when both rows happen to have the same revision.
export function agendaRowEdit(store: AgendaDrafts, item: AgendaItem) {
  const saved = resumeAgenda(store, item.id);
  const draft = saved?.draft ?? itemDraft(item);
  const state = !saved ? 'clean' : saved.pending || store.isWriting(item.id) ? 'pending'
    : draft.revision !== item.revision ? 'changed' : 'restored';
  return { draft, state };
}

export function forgetAgenda(store: AgendaDrafts | undefined, draft: AgendaDraft | null) {
  if (draft && store?.entries.get(draft.id)?.draft === draft) {
    store.entries.delete(draft.id);
    store.notify();
  }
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
  if (fields.notes !== original.notes) {
    // Clearing the generated end hint is a separate intent from editing the
    // human memo. Apply that operation to the fresh text on a conflict.
    const memo = focusMemo(original);
    next.notes = memo?.oldEnd && draft.notes === memo.withoutEnd
      ? displayNotes(latest) : draft.notes;
  }
  if (fields.date !== original.date) next.date = draft.date;
  if (fields.time !== original.time) {
    next.time = draft.time;
    if (next.time && !next.date) next.date = draft.date;
  }
  if (!next.date) next.time = '';
  return next;
}

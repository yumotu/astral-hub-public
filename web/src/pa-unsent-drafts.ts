import { parseComputerAuthorization } from '../../shared/computer-authorization.mjs';
import type { Runtime } from './pa-client';
import type { AgendaDrafts } from './agenda-draft';
import type { OutboxRow } from './message-outbox';

// Created by one signed-in Workspace. No persistent storage, files or credentials.
export type PaDrafts = {
  agenda?: AgendaDrafts;
  memories?: Map<string, { content: string; revision: number; compare: boolean }>;
  entries: Map<string, Draft>;
  attachmentCounts?: Map<string, number>;
  pendingConversation?: string;
  resume?: { runtime: Runtime | ''; computer: string };
};
export type Draft = {
  key: string;
  text: string;
  submission?: string;
  delegation?: string;
};

export const conversationKey = (id: string) => JSON.stringify(['conversation', id]);
export const delegateKey = (runtime: string, computer: string) =>
  JSON.stringify(['delegate', runtime, runtime === 'Remote' ? computer : '']);

// Keep the intent of file-only drafts too. Neither File objects nor file names
// or temporary upload references outlive the mounted composer.
export function expectAttachments(store: PaDrafts, key: string, count: number) {
  if (count > 0) (store.attachmentCounts ??= new Map()).set(key, count);
  else store.attachmentCounts?.delete(key);
}

export function bindConversation(store: PaDrafts, id: string, draft?: Draft) {
  const source = conversationKey('');
  const target = conversationKey(id);
  if (
    !id || store.pendingConversation !== id || store.entries.get(source) !== draft ||
    store.entries.has(target) || store.attachmentCounts?.has(target)
  ) return false;
  moveDraft(store, draft, target);
  expectAttachments(store, target, store.attachmentCounts?.get(source) ?? 0);
  expectAttachments(store, source, 0);
  delete store.pendingConversation;
  return true;
}

// Each edit is a new snapshot, even when someone retypes exactly the same sentence.
// Blank text and authorization commands belong only to the mounted editor.
export function editDraft(store: PaDrafts, key: string, text: string): Draft {
  const next = { key, text };
  if (text.trim() && !parseComputerAuthorization(text)) store.entries.set(key, next);
  else store.entries.delete(key);
  return next;
}

export function clearSnapshot(store: PaDrafts, draft?: Draft) {
  if (!draft || store.entries.get(draft.key) !== draft) return false;
  store.entries.delete(draft.key);
  return true;
}

// A successful create or the first executor listing can give the current editor a concrete target.
export function moveDraft(store: PaDrafts, draft: Draft | undefined, destination: string) {
  if (store.entries.has(destination) || !draft || !clearSnapshot(store, draft)) return;
  draft.key = destination;
  store.entries.set(destination, draft);
}

export function confirmDelegation(store: PaDrafts, id: string) {
  for (const draft of store.entries.values()) {
    if (draft.delegation === id) {
      store.entries.delete(draft.key);
      return draft;
    }
  }
}

// An explicit handoff owns the text while queued. If delivery fails, the existing
// outbox actions can retry the original ID. A later edit always takes precedence.
export function settleSubmissions(
  store: PaDrafts,
  rows: readonly { payload: { id: string }; status: string }[],
) {
  for (const draft of store.entries.values()) {
    if (!draft.submission) continue;
    const row = rows.find((item) => item.payload.id === draft.submission);
    if (!row || row.status === 'accepted') store.entries.delete(draft.key);
  }
}

// The history endpoint is scoped to one native conversation. The task feed
// spans all conversations; either source can acknowledge a submitted message.
export function paDelivery(
  rows: readonly OutboxRow[],
  conversationId: string | undefined,
  history: readonly { id: string }[],
  tasks: readonly { id: string; conversationId?: string | null }[],
) {
  const observed: string[] = [];
  const pending: OutboxRow[] = [];
  const blocked = new Set<string>();
  if (conversationId) {
    const known = new Set(history.map(turn => turn.id));
    for (const task of tasks) if (task.conversationId === conversationId) known.add(task.id);
    let uncertain = false;
    for (const row of rows) {
      const { id, conversationId: target } = row.payload;
      if (target !== conversationId) continue;
      if (known.has(id)) {
        observed.push(id);
        continue;
      }
      if (uncertain && row.status === 'queued') blocked.add(id);
      if (row.status === 'unknown') uncertain = true;
      pending.push(row);
    }
  }
  return { observed, pending, blocked };
}

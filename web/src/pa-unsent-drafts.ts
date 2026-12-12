import { parseComputerAuthorization } from '../../shared/computer-authorization.mjs';
import type { Runtime } from './pa-client';
import type { AgendaDrafts } from './agenda-draft';

// Created by one signed-in Workspace. No persistent storage, files or credentials.
export type PaDrafts = {
  agenda?: AgendaDrafts;
  memories?: Map<string, { content: string; revision: number; compare: boolean }>;
  entries: Map<string, Draft>;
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

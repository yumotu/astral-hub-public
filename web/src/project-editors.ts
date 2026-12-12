import type { statuses } from './project-brief';

export type EvidenceInput = { label: string; reference: string; version: string; commit: string };
export type StageInput = {
  id: string;
  title: string;
  status: keyof typeof statuses;
  blocker: string;
  nextStep: string;
  evidence: EvidenceInput[];
};
export type Draft = {
  revision: number;
  version: string;
  commit: string;
  nextStep: string;
  stages: StageInput[];
};
type Editor = { draft: Draft; conflict: boolean };

// Owned by one signed-in session, not by the transient overview panel.
// Only the editor subscribes, so typing need not render the entire workbench.
export function createProjectEditors() {
  let entries = new Map<string, Editor>();
  const listeners = new Set<() => void>();
  return {
    entries: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setEditor(id: string, value: Editor | null, expected?: Draft) {
      // A save from a previous mount must not clear a newer edit.
      if (expected && entries.get(id)?.draft !== expected) return;
      entries = new Map(entries);
      if (value) entries.set(id, value);
      else entries.delete(id);
      for (const notify of listeners) notify();
    },
  };
}

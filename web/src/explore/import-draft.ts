// One workspace owns this in-memory draft. Nothing is serialized to the URL or device.
type Capture = { text: string; truncated: boolean };
type Draft = {
  title: string;
  text: string;
  sourceId?: string;
  fromInbox?: boolean;
  projectCaptureId?: string;
};
type Snapshot = { draft: Draft; incoming?: Draft; requested: boolean };

export function createImportWorkspace() {
  const empty = (): Snapshot => ({ draft: { title: '', text: '' }, requested: false });
  let state = empty();
  const listeners = new Set<() => void>();
  function publish(next: Snapshot) {
    state = next;
    for (const notify of listeners) notify();
  }
  function titleFor(raw: string) {
    return Array.from(raw.trim().split(/[\r\n]/, 1)[0])
      .slice(0, 120)
      .join('');
  }
  function offer(incoming: Draft) {
    const { draft } = state;
    // Reopening the same source preserves edits to its title and relation.
    if (
      draft.fromInbox === incoming.fromInbox &&
      draft.projectCaptureId === incoming.projectCaptureId &&
      draft.text === incoming.text
    )
      publish({ draft, requested: true });
    else if (draft.title || draft.text || draft.sourceId)
      publish({ draft, incoming, requested: true });
    else publish({ draft: incoming, requested: true });
    return true;
  }
  return {
    read: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    // A lost response should not duplicate an import on returning to Explore.
    receipts: new Map<string, string>(),
    edit(change: (draft: Draft) => Draft) {
      publish({ ...state, draft: change(state.draft) });
    },
    offer({ text, truncated }: Capture) {
      if (truncated || !text.trim()) return false;
      return offer({ title: titleFor(text), text, fromInbox: true });
    },
    offerProject({ id, title, text }: { id: string; title: string; text: string }) {
      if (!id || !text.trim()) return false;
      return offer({ title: titleFor(title.trim() || text), text, projectCaptureId: id });
    },
    opened() {
      if (state.requested) publish({ ...state, requested: false });
    },
    resolve(replace: boolean) {
      if (state.incoming)
        publish({ draft: replace ? state.incoming : state.draft, requested: false });
    },
    imported(submitted: Draft) {
      if (state.draft === submitted) publish(empty());
    },
  };
}
export type ImportWorkspace = ReturnType<typeof createImportWorkspace>;

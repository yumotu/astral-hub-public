import type { ChatFile } from './ChatFiles';
import type { ComposerNoticeState } from './ComposerNotice';
import type { Conversation } from './ConversationMenu';

type PiDraft = {
  input: string;
  staged: ChatFile[];
  pending: string | null;
  access?: 'read' | 'edit';
  notice?: ComposerNoticeState;
};

// Only a mount identity. No user data or session token in component keys.
let instance = 0;
export function createPiWorkspaceDrafts() {
  const entries = new Map<string, PiDraft>();
  const branches = new Map<string, { id: string; edited: boolean }>();
  return {
    instance: ++instance,
    entries,
    localProjects: new Map<string, string>(),
    beginFork(key: string) {
      const pending = branches.get(key) ?? { id: crypto.randomUUID(), edited: false };
      branches.set(key, pending);
      return pending.id;
    },
    remember(id: string, draft: PiDraft) {
      if (!draft.input && !draft.staged.length && !draft.notice) {
        entries.delete(id);
        return;
      }
      entries.set(id, draft);
      // The server may have listed the new conversation before the fork receipt
      // arrived. A later clear or send must not undo the fact that it was edited.
      for (const pending of branches.values())
        if (pending.id === id) pending.edited = true;
    },
    finishFork(key: string, id: string, initial: PiDraft) {
      const pending = branches.get(key);
      if (pending?.id !== id) return 'stale';
      branches.delete(key);
      const saved = entries.get(id);
      if (pending.edited || saved?.input || saved?.notice || saved?.staged.length) return 'preserved';
      entries.set(id, initial);
      return 'initialized';
    },
    forgetForks(id: string) {
      for (const [key, pending] of branches)
        if (key.startsWith(id + ':') || pending.id === id) branches.delete(key);
    },
    rows: [] as Conversation[],
  };
}
export type PiWorkspaceDrafts = ReturnType<typeof createPiWorkspaceDrafts>;

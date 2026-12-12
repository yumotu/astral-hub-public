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
  return {
    instance: ++instance,
    entries: new Map<string, PiDraft>(),
    localProjects: new Map<string, string>(),
    branches: new Map<string, string>(),
    rows: [] as Conversation[],
  };
}
export type PiWorkspaceDrafts = ReturnType<typeof createPiWorkspaceDrafts>;

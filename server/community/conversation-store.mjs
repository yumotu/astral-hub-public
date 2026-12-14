import { conversationList } from '../../shared/pi-conversation-list.mjs';
import { serverPiRuntime } from '../agent-bindings.mjs';
import { agentRunState } from '../../shared/agent-runtime.mjs';

export function createUnifiedList({ store, accounts, tasks, conversationMetadata, helperBusy, helperClosed }) {
  return (owner) =>
    conversationList({
      history: accounts.piConversations(owner),
      tasks: tasks.all(owner).filter((t) => !t.assistance),
      metadata: conversationMetadata.list(owner),
    })
      .filter(
        (c) =>
          !store.db
            .prepare('SELECT 1 FROM pi_assistance_conversations WHERE owner=? AND id=?')
            .get(owner, c.id) || !c.archivedAt,
      )
      .map((c) => {
        const live = tasks
          .all(owner)
          .find(
            (t) =>
              t.conversationId === c.id &&
              ['queued', 'running', 'stopping', 'delivering', 'accepted', 'interrupted'].includes(
                t.status,
              ),
          );
        return {
          ...c,
          runtime: serverPiRuntime(owner, c.id, c.projectId),
          runState: live
            ? { ...agentRunState(live), busy: true }
            : {
                busy: helperBusy(owner, c.id) || helperClosed(owner, c.id),
                label: '操作结果待核对',
              },
        };
      });
}

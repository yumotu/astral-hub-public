import { randomUUID } from 'node:crypto';
import { fail } from '../accounts.mjs';
import { keyFor } from './pi-bridge.mjs';

export function createAssistanceLifecycle({
  store, now, options, activePi, bridge, getTasks, chatFiles, accounts, conversationMetadata, sessionContext,
  helperSaved, helperClosed, assertHelperOpen, helperParent, removeHelperBindings,
}) {
  const cleaningHelpers = new Map();
  const manualHelperDeletions = new Map();
  const helperOperations = new Map();
  let communityClosed = false;
  let helperLifetimesReady = false;
  let helperTimer;
  const isCleaning = (owner, id) => cleaningHelpers.has(`${owner}:${id}`);
  const pendingCleanup = (owner, id) => cleaningHelpers.get(`${owner}:${id}`);
  function recordHelperActivity(owner, task) {
    // A completed reply starts a fresh idle window; polling never extends it.
    if (
      helperLifetimesReady &&
      task.assistance === 'selection' &&
      ['done', 'cancelled'].includes(task.status)
    )
      store.db
        .prepare('UPDATE pi_assistance_lifetimes SET last_active=? WHERE owner=? AND id=?')
        .run(now(), owner, task.conversationId);
  }
  const helperBusy = (owner, id) =>
    activePi.has(`${owner}:${id}`) ||
    !!helperOperations.get(`${owner}:${id}`) ||
    !!store.db
      .prepare('SELECT 1 FROM pi_assistance_operations WHERE owner=? AND id=? LIMIT 1')
      .get(owner, id) ||
    !!store.db
      .prepare(
        `SELECT 1 FROM pi_tasks WHERE owner=? AND conversation_id=? AND (
        COALESCE(json_extract(state,'$.status'),'') NOT IN ('done','error','cancelled') OR
        (json_extract(state,'$.status')='error' AND (
          instr(COALESCE(json_extract(state,'$.error'),''),'未确认')>0 OR
          instr(COALESCE(json_extract(state,'$.error'),''),'中断')>0 OR
          instr(COALESCE(json_extract(state,'$.error'),''),'不完整')>0 OR
          instr(COALESCE(json_extract(state,'$.error'),''),'超时')>0 OR
          instr(COALESCE(json_extract(state,'$.error'),''),'未知')>0
        ))
      ) LIMIT 1`,
      )
      .get(owner, id) ||
    !!store.db
      .prepare(
        `SELECT 1 FROM pi_jobs WHERE owner=? AND conversation_id=? AND status NOT IN ('done','error','cancelled') LIMIT 1`,
      )
      .get(owner, id);
  async function helperOperation(owner, id, work, { native = true, operation = 'native' } = {}) {
    const key = `${owner}:${id}`;
    if (
      cleaningHelpers.has(key) ||
      store.db
        .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
        .get(owner, id)
    )
      throw fail(409, '对话已关闭或正在清理，请重新打开后操作。');
    // Reserve before dispatch, rather than after an error: a process death can
    // lose both the response and the catch handler. Only this operation's own
    // acknowledgement can settle its reservation; a later idle check cannot.
    const operationId =
      native &&
      store.db
        .prepare('SELECT 1 FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
        .get(owner, id)
        ? randomUUID()
        : null;
    if (operationId)
      store.db
        .prepare('INSERT INTO pi_assistance_operations VALUES(?,?,?,?,?,?)')
        .run(owner, id, operationId, operation, 'pending', now());
    helperOperations.set(key, (helperOperations.get(key) || 0) + 1);
    const settle = () => {
      if (operationId && !communityClosed)
        store.db
          .prepare('DELETE FROM pi_assistance_operations WHERE owner=? AND id=? AND operation_id=?')
          .run(owner, id, operationId);
    };
    try {
      const result = await work();
      settle();
      return result;
    } catch (error) {
      if (
        error.nativeOutcome === 'rejected' ||
        (!error.nativeOutcome && [400, 403, 404, 409, 413, 429].includes(error.status))
      )
        settle();
      else if (operationId && !communityClosed)
        store.db
          .prepare(
            "UPDATE pi_assistance_operations SET state='unknown' WHERE owner=? AND id=? AND operation_id=?",
          )
          .run(owner, id, operationId);
      throw error;
    } finally {
      const remaining = helperOperations.get(key) - 1;
      if (remaining) helperOperations.set(key, remaining);
      else helperOperations.delete(key);
    }
  }
  function helperLifetime(owner, id, parent) {
    const preference = store.db
      .prepare('SELECT ttl_hours FROM pi_assistance_preferences WHERE owner=? AND parent_key=?')
      .get(owner, parent.key);
    const prior = parent.aliases
      .map((key) =>
        store.db
          .prepare('SELECT ttl_hours FROM pi_assistance_preferences WHERE owner=? AND parent_key=?')
          .get(owner, key),
      )
      .find(Boolean);
    const ttlHours = preference?.ttl_hours || prior?.ttl_hours || 1;
    const row = store.db
      .prepare('SELECT last_active FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
      .get(owner, id);
    const saved = helperSaved(owner, id);
    return {
      ttlHours,
      expiresAt:
        saved || helperBusy(owner, id) ? null : (row?.last_active ?? now()) + ttlHours * 3600000,
      saved,
    };
  }
  function expireHelper(owner, id) {
    const key = `${owner}:${id}`;
    if (manualHelperDeletions.has(key)) return Promise.resolve(false);
    if (cleaningHelpers.has(key)) return cleaningHelpers.get(key);
    const work = (async () => {
      // Always recheck after asynchronous calls. Retaining a record while the
      // bridge is being contacted must take precedence over automatic expiry.
      const due = () => {
        const row = store.db
          .prepare('SELECT last_active FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
          .get(owner, id);
        if (!row || helperSaved(owner, id) || helperBusy(owner, id)) return false;
        return (
          row.last_active + helperLifetime(owner, id, helperParent(owner, id)).ttlHours * 3600000 <=
          now()
        );
      };
      if (communityClosed) return false;
      // A previous deletion may already have reached the native bridge. Keep
      // its binding and history, and require an explicit idempotent retry.
      assertHelperOpen(owner, id);
      if (!due()) return false;
      const health = await bridge('/health');
      if (communityClosed || !due()) return false;
      // A native deletion acknowledgement is required before any local history
      // is removed; older or unavailable bridges keep the entire record.
      if (health.nativeSessions !== true)
        throw fail(503, '暂时无法清理临时对话的原生会话，请稍后重试。');
      // Persist dispatch protection before deletion: a dropped reply or process
      // replacement must never let a new prompt recreate this native session.
      getTasks().closeConversation(owner, id);
      const result = await bridge('/sessions/delete', { sessionKey: keyFor(owner, id) });
      if (result.ok !== true) throw fail(502, '临时对话的原生会话清理尚未确认。');
      if (communityClosed || !due()) return false;
      // No submit/open/retention endpoint can enter this helper while it is
      // locked, so a successful native deletion cannot race a new prompt.
      getTasks().closeConversation(owner, id);
      await chatFiles.removeConversation(owner, id);
      if (communityClosed) return false;
      store.db.exec('SAVEPOINT expire_helper');
      try {
        store.db
          .prepare(
            'DELETE FROM pi_submission_receipts WHERE owner=? AND id IN (SELECT id FROM pi_tasks WHERE owner=? AND conversation_id=? UNION SELECT id FROM pi_turns WHERE owner=? AND conversation_id=?)',
          )
          .run(owner, owner, id, owner, id);
        accounts.deletePiConversation(owner, id);
        conversationMetadata.remove(owner, id);
        sessionContext.remove(owner, id);
        store.db
          .prepare(
            'DELETE FROM pi_task_events WHERE owner=? AND task_id IN (SELECT id FROM pi_tasks WHERE owner=? AND conversation_id=?)',
          )
          .run(owner, owner, id);
        store.db.prepare('DELETE FROM pi_tasks WHERE owner=? AND conversation_id=?').run(owner, id);
        store.db.prepare('DELETE FROM pi_jobs WHERE owner=? AND conversation_id=?').run(owner, id);
        removeHelperBindings(owner, id);
        store.db
          .prepare(
            "DELETE FROM agent_conversation_bindings WHERE owner=? AND origin='server' AND conversation_id=?",
          )
          .run(owner, id);
        options.unified?.()?.nativeDeleted(owner, { origin: 'server', nativeId: id });
        store.db.exec('RELEASE expire_helper');
      } catch (error) {
        store.db.exec('ROLLBACK TO expire_helper; RELEASE expire_helper');
        throw error;
      }
      return true;
    })();
    cleaningHelpers.set(key, work);
    void work
      .finally(() => {
        if (cleaningHelpers.get(key) === work) cleaningHelpers.delete(key);
      })
      .catch(() => {});
    return work;
  }
  async function refreshHelper(owner, id) {
    if (helperClosed(owner, id)) return;
    try {
      await expireHelper(owner, id);
    } catch (error) {
      // Deletion can complete natively while its response is lost. Preserve the
      // original binding as readable history, never renew or resend into it.
      if (!helperClosed(owner, id)) throw error;
    }
  }
  async function deletePiHistory(owner, id) {
    const manager = options.unified?.(),
      ref = { origin: 'server', nativeId: id };
    manager?.assertNativeDelete(owner, ref);
    if (helperBusy(owner, id) || getTasks().live(owner, id).length)
      throw fail(409, '请先停止任务并撤回队列后再删除。');
    const health = await bridge('/health');
    manager?.assertNativeDelete(owner, ref);
    if (helperBusy(owner, id) || getTasks().live(owner, id).length)
      throw fail(409, '请先停止任务并撤回队列后再删除。');
    if (health.nativeSessions !== true)
      throw fail(503, '暂时无法清理对话的原生会话，原记录已保留，请稍后重试。');
    getTasks().closeConversation(owner, id);
    if (health.scheduledTasks)
      await bridge('/schedules/conversation-delete', { ownerId: owner, conversationId: id });
    await bridge('/sessions/delete', { sessionKey: keyFor(owner, id) });
    await chatFiles.removeConversation(owner, id);
    store.db.exec('SAVEPOINT delete_pi_history');
    try {
      store.db
        .prepare(
          'DELETE FROM pi_submission_receipts WHERE owner=? AND id IN (SELECT id FROM pi_tasks WHERE owner=? AND conversation_id=? UNION SELECT id FROM pi_turns WHERE owner=? AND conversation_id=?)',
        )
        .run(owner, owner, id, owner, id);
      accounts.deletePiConversation(owner, id);
      conversationMetadata.remove(owner, id);
      sessionContext.remove(owner, id);
      store.db
        .prepare(
          'DELETE FROM pi_task_events WHERE owner=? AND task_id IN (SELECT id FROM pi_tasks WHERE owner=? AND conversation_id=?)',
        )
        .run(owner, owner, id);
      store.db.prepare('DELETE FROM pi_tasks WHERE owner=? AND conversation_id=?').run(owner, id);
      store.db.prepare('DELETE FROM pi_jobs WHERE owner=? AND conversation_id=?').run(owner, id);
      if (
        store.db
          .prepare('SELECT 1 FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
          .get(owner, id)
      )
        removeHelperBindings(owner, id);
      manager?.nativeDeleted(owner, ref);
      store.db.exec('RELEASE delete_pi_history');
    } catch (error) {
      store.db.exec('ROLLBACK TO delete_pi_history; RELEASE delete_pi_history');
      throw error;
    }
    options.sandboxNetwork?.revokeConversation(owner, id);
  }
  async function removeDedicatedHistory(owner, id, { join = false } = {}) {
    const key = `${owner}:${id}`;
    const pending = manualHelperDeletions.get(key) ?? cleaningHelpers.get(key);
    if (pending) {
      if (join) return pending;
      throw fail(409, '临时对话正在清理，请稍后再操作。');
    }
    const work = deletePiHistory(owner, id);
    manualHelperDeletions.set(key, work);
    try {
      await work;
    } finally {
      if (manualHelperDeletions.get(key) === work) manualHelperDeletions.delete(key);
    }
  }
  function start() {
    helperLifetimesReady = true;
    let sweeping = false;
    helperTimer = setInterval(async () => {
      if (communityClosed || sweeping) return;
      sweeping = true;
      try {
        const rows = store.db
          .prepare('SELECT owner,id FROM pi_assistance_lifetimes WHERE retained=0 AND last_active<=?')
          .all(now() - 3600000);
        for (const row of rows) {
          if (communityClosed) break;
          try {
            await expireHelper(row.owner, row.id);
          } catch {
            /* Retain records until native deletion is confirmed. */
          }
        }
      } finally {
        sweeping = false;
      }
    }, options.temporaryChatSweepMs ?? 60000);
    helperTimer.unref();
  }
  function close() {
    communityClosed = true;
    clearInterval(helperTimer);
  }
  return { isCleaning, pendingCleanup, recordHelperActivity, helperBusy, helperOperation, helperLifetime, expireHelper, refreshHelper, removeDedicatedHistory, start, close };
}

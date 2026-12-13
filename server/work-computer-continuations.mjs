import { fail } from './accounts.mjs';
import { questionContinuation } from './question-continuation.mjs';

const resumable = new Set(['queued', 'running', 'waiting_user', 'unknown']);

export function createComputerContinuationLinks(db) {
  const row = db.prepare('SELECT * FROM relay_jobs WHERE owner=? AND id=?');
  const matches = (binding, job) =>
    job &&
    job.owner === binding.owner &&
    job.conversation_id === binding.task_id &&
    job.device_id === binding.device_id &&
    job.project_id === binding.project_id &&
    job.access === binding.access &&
    job.execute === binding.execute &&
    !job.parent_id;

  // Authorization comes from the original delegation. An admitted successor
  // must have both the parent's confirmed answer marker and its matching receipt.
  function resolve(binding, requestedId) {
    let current = row.get(binding.owner, binding.job_id);
    if (!matches(binding, current) || current.resumed || current.input !== binding.task_input)
      return null;
    const seen = new Set();
    while (true) {
      if (current.id === requestedId) return current;
      if (seen.has(current.id)) return null;
      seen.add(current.id);
      const state = JSON.parse(current.state || '{}');
      const next = state.questionContinuation && row.get(binding.owner, state.questionContinuation);
      if (!matches(binding, next) || !next.resumed || current.status !== 'interrupted')
        return requestedId ? null : current;
      const reply = state.uiRequests?.find((item) => item.continuedAs === next.id);
      if (!reply || !sameComputerContinuationSettings(current, next))
        return requestedId ? null : current;
      try {
        const continuation = questionContinuation(
          binding.owner,
          {
            id: current.id,
            status: current.status,
            input: current.input,
            uiRequests: state.uiRequests,
            longGoal: state.longGoal,
          },
          { id: reply.id, value: next.input },
        );
        if (
          !continuation.reused ||
          continuation.id !== next.id ||
          JSON.stringify(continuation.resumeQuestion) !== next.resumed
        )
          return requestedId ? null : current;
      } catch {
        return requestedId ? null : current;
      }
      current = next;
    }
  }
  return resolve;
}

export function sameComputerContinuationSettings(original, next) {
  try {
    return (
      (original.thinking_level || 'off') === (next.thinking_level || 'off') &&
      (original.scheduled || null) === (next.scheduled || null) &&
      JSON.stringify(JSON.parse(original.attachments || '[]')) ===
        JSON.stringify(JSON.parse(next.attachments || '[]'))
    );
  } catch {
    return false;
  }
}

// Only a new, verified answer may reopen an interrupted delegation. Preserve
// the original task and authorization while recording its successor atomically.
export function queueComputerContinuation(db, owner, id, at) {
  const current = db
    .prepare('SELECT status,progress FROM superagent_tasks WHERE owner=? AND id=?')
    .get(owner, id);
  if (!resumable.has(current?.status)) throw fail(409, '电脑委派已经结束，无法续接。');
  db.prepare(
    "UPDATE superagent_tasks SET status='queued',report='',attention='',revision=revision+1,updated_at=? WHERE owner=? AND id=?",
  ).run(at, owner, id);
  db.prepare(
    'INSERT INTO superagent_task_events(owner,task_id,event,created_at) VALUES(?,?,?,?)',
  ).run(
    owner,
    id,
    JSON.stringify({ type: 'report', status: 'queued', progress: current.progress }),
    at,
  );
}

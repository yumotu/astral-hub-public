import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createComputerContinuationLinks } from '../server/work-computer-continuations.mjs';
import { continuedQuestions, questionContinuation } from '../server/question-continuation.mjs';

test('a saved continuation must have a matching authorization, question and receipt', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE relay_jobs (
    id TEXT PRIMARY KEY, owner TEXT, conversation_id TEXT, device_id TEXT, project_id TEXT,
    access TEXT, execute INTEGER, parent_id TEXT, status TEXT, input TEXT, state TEXT, resumed TEXT,
    attachments TEXT, thinking_level TEXT, scheduled TEXT
  )`);
  const binding = {
    owner: randomUUID(),
    task_id: randomUUID(),
    job_id: randomUUID(),
    device_id: randomUUID(),
    project_id: randomUUID(),
    access: 'read',
    execute: 0,
    task_input: 'Synthetic delegated inspection',
  };
  const pending = {
    id: randomUUID(),
    source: 'ask_user',
    questionId: randomUUID(),
    toolCallId: 'inspect-question',
    method: 'input',
    title: 'Which file to inspect?',
    status: 'pending',
  };
  const input = { id: pending.id, value: 'README.md' };
  const next = questionContinuation(
    binding.owner,
    {
      id: binding.job_id,
      status: 'interrupted',
      input: binding.task_input,
      uiRequests: [pending],
    },
    input,
  );
  const link = {
    uiRequests: continuedQuestions([pending], input, next),
    questionContinuation: next.id,
  };
  const insert = db.prepare('INSERT INTO relay_jobs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const insertJob = (id, status, text, state = {}, receipt = null) =>
    insert.run(
      id,
      binding.owner,
      binding.task_id,
      binding.device_id,
      binding.project_id,
      binding.access,
      binding.execute,
      null,
      status,
      text,
      JSON.stringify(state),
      receipt && JSON.stringify(receipt),
      '[]',
      'off',
      null,
    );
  insertJob(binding.job_id, 'interrupted', binding.task_input, link);
  insertJob(next.id, 'queued', input.value, {}, next.resumeQuestion);
  const resolve = createComputerContinuationLinks(db);
  assert.equal(resolve(binding, binding.job_id).id, binding.job_id);
  assert.equal(resolve(binding).id, next.id);
  assert.equal(resolve(binding, next.id).id, next.id);
  for (const [column, replacement] of Object.entries({
    owner: randomUUID(),
    conversation_id: randomUUID(),
    device_id: randomUUID(),
    project_id: randomUUID(),
    access: 'edit',
    execute: 1,
    parent_id: randomUUID(),
    input: 'Different answer',
    resumed: JSON.stringify({ ...next.resumeQuestion, previousTaskId: randomUUID() }),
    attachments: JSON.stringify([randomUUID()]),
    thinking_level: 'high',
    scheduled: '{}',
  })) {
    db.exec('SAVEPOINT invalid_link');
    db.prepare(`UPDATE relay_jobs SET ${column}=? WHERE id=?`).run(replacement, next.id);
    assert.equal(resolve(binding, next.id), null, column);
    assert.equal(resolve(binding).id, binding.job_id, column);
    db.exec('ROLLBACK TO invalid_link; RELEASE invalid_link');
  }
  db.prepare('UPDATE relay_jobs SET state=? WHERE id=?').run(
    JSON.stringify({ ...link, uiRequests: [pending] }),
    binding.job_id,
  );
  assert.equal(
    resolve(binding, next.id),
    null,
    'a job with only a forward pointer has no authorization',
  );
});

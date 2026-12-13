import { randomUUID } from 'node:crypto';

// Snapshot of an approved synthetic computer delegation. Use this only for tests
// past the grant decision. Production still parses, matches and admits the exact
// owner, job, target and instruction through its normal authenticated routes.
export function seedRelayDelegation(db, owner, job, timestamp = new Date().toISOString()) {
  const access = job.access || 'read';
  const execute = Number(!!job.execute);
  const grant = access === 'edit' || execute ? randomUUID() : null;
  db.exec('SAVEPOINT synthetic_relay_delegation');
  try {
    db.prepare(
      `INSERT INTO superagent_tasks(owner,id,title,input,runtime,conversation_id,project_id,status,created_at,updated_at)
       VALUES(?,?,?,?, 'Remote', ?,?,'queued',?,?)`,
    ).run(
      owner,
      job.conversationId,
      'Synthetic delegated task',
      job.input,
      job.conversationId,
      job.projectId,
      timestamp,
      timestamp,
    );
    if (grant)
      db.prepare(
        `INSERT INTO superagent_computer_grants(owner,id,device_id,project_id,access,execute,task_id,created_at)
       VALUES(?,?,?,?,?,?,?,?)`,
      ).run(
        owner,
        grant,
        job.deviceId,
        job.projectId,
        access,
        execute,
        job.conversationId,
        timestamp,
      );
    db.prepare(
      `INSERT INTO superagent_computer_tasks(owner,task_id,job_id,device_id,project_id,access,execute,state,grant_id,signature)
       VALUES(?,?,?,?,?,?,?,'dispatching',?,?)`,
    ).run(
      owner,
      job.conversationId,
      job.id,
      job.deviceId,
      job.projectId,
      access,
      execute,
      grant,
      JSON.stringify(job),
    );
    db.exec('RELEASE synthetic_relay_delegation');
  } catch (error) {
    db.exec('ROLLBACK TO synthetic_relay_delegation; RELEASE synthetic_relay_delegation');
    throw error;
  }
}

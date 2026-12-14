// Runtime recovery runs at the same constructor boundaries on every startup.
export function recoverAccountJobs(db) {
  db.prepare(
    "UPDATE pi_jobs SET status='interrupted',error='服务重启，任务结果未确认；请检查文件后再发起新任务。' WHERE status='running'",
  ).run();
}

export function initializeAssistanceLifetimes(db, now) {
  // Legacy temporary histories get an initial idle window. Records explicitly
  // saved to the main list remain retained even if they are archived later.
  db.prepare(
    `INSERT OR IGNORE INTO pi_assistance_lifetimes(owner,id,last_active,retained)
      SELECT a.owner,a.id,?,CASE WHEN c.id IS NOT NULL AND c.archived_at IS NULL THEN 1 ELSE 0 END
      FROM pi_assistance_conversations a LEFT JOIN pi_conversations c ON c.owner=a.owner AND c.id=a.id WHERE a.kind='selection'`,
  ).run(now());
}

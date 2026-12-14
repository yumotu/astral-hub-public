import { up as baseline } from './001_core_baseline.mjs';

// The array index is the version immediately before the corresponding step.
const migrations = [baseline];
export const LATEST_SCHEMA_VERSION = migrations.length;

export function readSchemaVersion(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version < 0 || version > LATEST_SCHEMA_VERSION)
    throw new Error(
      `Unsupported SQLite schema version ${version} (latest: ${LATEST_SCHEMA_VERSION})`,
    );
  return version;
}

export function migrate(db) {
  if (readSchemaVersion(db) === LATEST_SCHEMA_VERSION) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    // Another process may have upgraded while this connection waited for the lock.
    const current = readSchemaVersion(db);
    for (let version = current; version < LATEST_SCHEMA_VERSION; version++) {
      migrations[version](db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { createAccounts } from '../server/accounts.mjs';
import { createCommunity } from '../server/community.mjs';
import { createExplore } from '../server/explore.mjs';
import { createApp } from '../server/index.mjs';
import { LATEST_SCHEMA_VERSION, migrate } from '../server/migrations/index.mjs';
import { createStore } from '../server/store.mjs';

const fixture = new URL('./fixtures/sqlite-v0.12.1.sqlite.gz', import.meta.url);
const appOptions = {
  token: 'migration-test-token-0000000000000000',
  now: () => Date.parse('2026-12-01T00:00:00.000Z'),
  startInvestmentScheduler: false,
  startFocusRadar: false,
  startBriefings: false,
  startSuperagentDph: false,
  startPersonalSchedules: false,
  notifications: { start: false },
  dshRemote: { enabled: false, chatEnabled: false, managed: false },
  piConfig: {},
  aiConfig: {},
};
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const schema = (db) =>
  db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
const identifier = (name) => '"' + name.replaceAll('"', '""') + '"';

async function databasePath(t, captured = false) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-migrations-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'astral.sqlite');
  if (captured) await writeFile(path, gunzipSync(await readFile(fixture)));
  return { dir, path };
}

function snapshot(db) {
  const objects = schema(db);
  const tables = objects.filter(({ type }) => type === 'table');
  const rows = Object.fromEntries(
    tables.map(({ name }) => {
      const table = identifier(name);
      const order = db
        .prepare(`PRAGMA table_xinfo(${table})`)
        .all()
        .map(({ name: column }) => identifier(column))
        .join(', ');
      return [name, db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all()];
    }),
  );
  return { objects, rows };
}

function checkIntegrity(db) {
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

async function withApp(dir, inspect) {
  const { server, store } = await createApp({ ...appOptions, dataDir: dir });
  try {
    return inspect(store);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

test('a fresh app creates the full 0.12.1 schema at the numbered version', async (t) => {
  const { path: oldPath } = await databasePath(t, true);
  const historical = new DatabaseSync(oldPath, { readOnly: true });
  let expected;
  try {
    expected = schema(historical);
    assert.equal(version(historical), 0);
  } finally {
    historical.close();
  }

  const { dir } = await databasePath(t);
  await withApp(dir, ({ db }) => {
    assert.equal(version(db), LATEST_SCHEMA_VERSION);
    const actual = schema(db);
    assert.deepEqual(
      actual
        .filter(({ type, name }) => type === 'table' && name.startsWith('sqlite_'))
        .map(({ name }) => name),
      ['sqlite_sequence'],
    );
    assert.equal(
      actual.filter(({ type, name }) => type === 'table' && !name.startsWith('sqlite_')).length,
      123,
    );
    assert.equal(actual.length, 306);
    assert.deepEqual(actual, expected);
    checkIntegrity(db);
  });
});

test('the captured e803a2f database upgrades and restarts without changing any schema or rows', async (t) => {
  const { dir, path } = await databasePath(t, true);
  const historical = new DatabaseSync(path, { readOnly: true });
  let before;
  try {
    before = snapshot(historical);
    assert.equal(version(historical), 0);
    assert.equal(before.rows.pi_turns[0].thinking, '合成推理');
    assert.equal(before.rows.explore_conversations[0].id, 'old-explore');
    assert.equal(before.rows.pi_submission_receipts[0].id, 'old-request');
    assert.equal(before.rows.pi_assistance_lifetimes[0].id, 'old-selection');
    assert.equal(before.rows.sqlite_sequence[0].seq, 1);
    assert.deepEqual(
      before.rows.migrations.map(({ name }) => name),
      ['earlier-marker', 'private-v1'],
    );
  } finally {
    historical.close();
  }

  for (let startup = 0; startup < 2; startup++) {
    await withApp(dir, (store) => {
      assert.equal(version(store.db), LATEST_SCHEMA_VERSION);
      assert.deepEqual(snapshot(store.db), before);
      assert.deepEqual(store.all(), [
        { id: 'deleted-note', data: null, deleted: true },
        { id: 'old-note', data: { text: '合成的新记录' }, deleted: false },
      ]);
      assert.deepEqual(store.plugins(), []);
      checkIntegrity(store.db);
    });
  }
});

test('an incomplete old store imports only missing private rows and fills missing Pi columns', async (t) => {
  const { path } = await databasePath(t);
  const old = new DatabaseSync(path);
  try {
    old.exec(`
      CREATE TABLE records(id TEXT PRIMARY KEY,data TEXT,deleted INTEGER NOT NULL DEFAULT 0);
      INSERT INTO records VALUES ('deleted','{"stale":true}',0),('copied','{"old":true}',0);
      CREATE TABLE private_records(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
      INSERT INTO private_records VALUES ('legacy','deleted',NULL,1);
      CREATE TABLE chat_messages(id TEXT PRIMARY KEY,data TEXT,deleted INTEGER NOT NULL DEFAULT 0);
      INSERT INTO chat_messages VALUES ('chat','{"chat":true}',0);
      CREATE TABLE plugins(id TEXT PRIMARY KEY,manifest TEXT NOT NULL);
      INSERT INTO plugins VALUES ('plugin','{"id":"plugin"}');
      CREATE TABLE migrations(name TEXT PRIMARY KEY);
      INSERT INTO migrations VALUES ('older-marker');
      CREATE TABLE pi_turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL,owner TEXT NOT NULL,
        conversation_id TEXT NOT NULL,input TEXT NOT NULL,output TEXT NOT NULL,created_at TEXT NOT NULL,
        thinking TEXT,UNIQUE(owner,id));
      INSERT INTO pi_turns(id,owner,conversation_id,input,output,created_at,thinking)
        VALUES ('turn','owner','chat','Question','Answer','2026-12-01','Stored thinking');
    `);
  } finally {
    old.close();
  }

  const store = createStore(path);
  try {
    assert.equal(version(store.db), LATEST_SCHEMA_VERSION);
    assert.deepEqual(store.all(), [
      { id: 'copied', data: { old: true }, deleted: false },
      { id: 'deleted', data: null, deleted: true },
    ]);
    assert.deepEqual(store.syncChat([]), [{ id: 'chat', data: { chat: true }, deleted: false }]);
    assert.deepEqual(store.plugins(), [{ id: 'plugin' }]);
    assert.deepEqual(store.all('another-user'), []);
    const turn = store.db.prepare('SELECT * FROM pi_turns').get();
    assert.equal(turn.thinking, 'Stored thinking');
    assert.equal(turn.output, 'Answer');
    for (const column of [
      'project_id',
      'access',
      'tools',
      'timeline',
      'attachments',
      'artifacts',
      'supplements',
      'execution',
    ])
      assert.equal(turn[column], null, column);
    assert.deepEqual(
      store.db
        .prepare('SELECT name FROM migrations ORDER BY name')
        .all()
        .map(({ name }) => name),
      ['older-marker', 'private-v1'],
    );
  } finally {
    store.close();
  }
});

test('each domain constructor supports a previously uninitialized direct SQLite connection', async (t) => {
  const { dir } = await databasePath(t);
  for (const [create, table, verify] of [
    [createAccounts, 'pi_turns', (accounts) => assert.equal(accounts.initialized(), false)],
    [
      (db) =>
        createCommunity(
          { db },
          {
            token: appOptions.token,
            body: async () => ({}),
            options: { filesDir: dir, piConfig: {} },
          },
        ),
      'pi_assistance_lifetimes',
      (community) => community.close(),
    ],
    [createExplore, 'explore_conversations', (explore) => assert.ok(explore)],
  ]) {
    const db = new DatabaseSync(':memory:');
    try {
      verify(create(db));
      assert.equal(version(db), LATEST_SCHEMA_VERSION);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM ' + table).get().total, 0);
      checkIntegrity(db);
    } finally {
      db.close();
    }
  }
});

test('a failed late import rolls back DDL, earlier copies, receipts and version, then can be retried', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE records(id TEXT PRIMARY KEY,data TEXT,deleted INTEGER NOT NULL DEFAULT 0);
      INSERT INTO records VALUES ('note','{"legacy":true}',0);
      CREATE TABLE private_records(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
      CREATE TABLE plugins(id TEXT PRIMARY KEY,manifest TEXT NOT NULL);
      INSERT INTO plugins VALUES ('bad','invalid');
      CREATE TABLE private_plugins(owner TEXT NOT NULL,id TEXT NOT NULL,
        manifest TEXT NOT NULL CHECK(json_valid(manifest)),PRIMARY KEY(owner,id));
    `);
    const before = snapshot(db);
    assert.throws(() => migrate(db), /CHECK constraint failed: json_valid/);
    assert.equal(db.isTransaction, false);
    assert.equal(version(db), 0);
    assert.deepEqual(snapshot(db), before);

    db.exec(`UPDATE plugins SET manifest='{"id":"bad"}'`);
    migrate(db);
    assert.equal(version(db), LATEST_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT id FROM private_plugins').get().id, 'bad');
    assert.equal(db.prepare('SELECT id FROM private_records').get().id, 'note');
    checkIntegrity(db);
  } finally {
    db.close();
  }
});

test('unknown forward and negative versions fail before changing schema or data', async (t) => {
  const { path } = await databasePath(t);
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES ('unmodified');");
    const before = snapshot(db);
    const { journal_mode: journalMode } = db.prepare('PRAGMA journal_mode').get();
    for (const unsupported of [LATEST_SCHEMA_VERSION + 1, -1]) {
      db.exec(`PRAGMA user_version = ${unsupported}`);
      assert.throws(
        () => createStore(path),
        new RegExp(`Unsupported SQLite schema version ${unsupported}\\b`),
      );
      assert.equal(version(db), unsupported);
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, journalMode);
      assert.deepEqual(snapshot(db), before);
    }
  } finally {
    db.close();
  }
});

test(
  'the migrator rechecks the version after acquiring SQLite’s write lock',
  { timeout: 10_000 },
  async (t) => {
    const { path } = await databasePath(t);
    const db = new DatabaseSync(path);
    const peer = new Worker(
      `
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData.path);
    db.exec('BEGIN IMMEDIATE; PRAGMA user_version = ' + workerData.version);
    parentPort.once('message', () => {
      db.exec('COMMIT');
      db.close();
    });
    parentPort.postMessage('locked');
  `,
      { eval: true, execArgv: [], workerData: { path, version: LATEST_SCHEMA_VERSION + 1 } },
    );
    t.after(() => peer.terminate());
    try {
      assert.deepEqual(await once(peer, 'message'), ['locked']);
      db.exec('PRAGMA busy_timeout = 5000');
      assert.equal(version(db), 0);
      const exited = once(peer, 'exit');
      const exec = db.exec.bind(db);
      // Release the peer only after migrate() has read the old version.
      db.exec = (sql) => {
        if (sql === 'BEGIN IMMEDIATE') peer.postMessage('commit');
        return exec(sql);
      };
      assert.throws(() => migrate(db), /Unsupported SQLite schema version/);
      assert.deepEqual(await exited, [0]);
      assert.equal(version(db), LATEST_SCHEMA_VERSION + 1);
      assert.equal(db.isTransaction, false);
      assert.deepEqual(schema(db), []);
    } finally {
      db.close();
    }
  },
);

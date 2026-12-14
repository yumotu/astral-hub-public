// Rebuild the SQLite fixture using the actual v0.12.1 application. The tests only
// read the committed fixture, so running them does not require Git history.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url)));
const revision = 'e803a2fd1941845cba6a31bc48fffda019c24ba9';
const root = await mkdtemp(join(tmpdir(), 'astral-sqlite-v0121-'));

try {
  const source = join(root, 'source');
  const archive = join(root, 'baseline.tar');
  await mkdir(source);
  execFileSync(
    'git',
    [
      '--no-lazy-fetch',
      'archive',
      '--output=' + archive,
      revision,
      'server',
      'shared',
      'deploy/pi',
      'integrations',
      'package.json',
    ],
    { cwd: repo },
  );
  execFileSync('tar', ['-xf', archive, '-C', source]);
  await symlink(join(repo, 'node_modules'), join(source, 'node_modules'), 'junction');

  // Standalone capture process: disable inherited deployment configuration.
  for (const name of Object.keys(process.env))
    if (!['PATH', 'SystemRoot'].includes(name)) delete process.env[name];
  process.chdir(root);

  const { createApp } = await import(pathToFileURL(join(source, 'server/index.mjs')));
  const createdAt = '2026-12-01T00:00:00.000Z';
  const options = {
    token: 'fixture-only-token-' + 'a'.repeat(32),
    dataDir: join(root, 'data'),
    now: () => Date.parse(createdAt),
    notifications: { start: false },
    startInvestmentScheduler: false,
    startFocusRadar: false,
    startBriefings: false,
    startSuperagentDph: false,
    startPersonalSchedules: false,
  };

  async function start(seed) {
    const {
      server,
      store: { db },
    } = await createApp(options);
    try {
      seed?.(db);
    } finally {
      await new Promise((done) => server.close(done));
    }
  }

  await start((db) => {
    db.prepare(
      `INSERT INTO users(id,username,display_name,password,role,space,created_at)
      VALUES ('fixture-owner','fixture-owner','合成历史账号','disabled','admin','legacy',?)`,
    ).run(createdAt);
    db.prepare('INSERT INTO records(id,data) VALUES (?,?)').run(
      'old-note',
      '{"text":"合成旧记录"}',
    );
    db.prepare('INSERT INTO private_records(owner,id,data) VALUES (?,?,?)').run(
      'legacy',
      'old-note',
      '{"text":"合成的新记录"}',
    );
    db.prepare('INSERT INTO private_records(owner,id,deleted) VALUES (?,?,1)').run(
      'legacy',
      'deleted-note',
    );
    db.exec(`INSERT INTO plugins VALUES ('removed-plugin','{"id":"removed-plugin"}');
      INSERT INTO migrations VALUES ('earlier-marker');
      INSERT INTO pi_submission_receipts VALUES ('fixture-owner','old-request','合成请求');
      INSERT INTO pi_assistance_conversations VALUES ('fixture-owner','old-selection','selection');`);
    db.prepare(
      `INSERT INTO pi_turns(id,owner,conversation_id,input,output,created_at,thinking)
      VALUES ('old-turn','fixture-owner','old-chat','合成问题','合成答案',?,'合成推理')`,
    ).run(createdAt);
    db.prepare(
      `INSERT INTO explore_conversations
      (owner,id,relation,title,anchor,import_text,source_context,messages,created_at,updated_at)
      VALUES ('fixture-owner','old-explore','root','合成探索','选区','','{}','[]',?,?)`,
    ).run(createdAt, createdAt);
  });
  // Capture settled rows, including the old application's own startup backfills.
  await start();

  const database = join(options.dataDir, 'astral.sqlite');
  const compressed = gzipSync(await readFile(database), { level: 9 });
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const objects = db
      .prepare(
        `SELECT type,name,tbl_name,sql FROM sqlite_schema
      ORDER BY type,name`,
      )
      .all();
    const tables = objects.filter(
      ({ type, name }) => type === 'table' && !name.startsWith('sqlite_'),
    );
    const sqliteTables = objects.filter(
      ({ type, name }) => type === 'table' && name.startsWith('sqlite_'),
    );
    const schema = {
      revision,
      userVersion: db.prepare('PRAGMA user_version').get().user_version,
      sqliteVersion: db.prepare('SELECT sqlite_version() AS version').get().version,
      fixtureSha256: createHash('sha256').update(compressed).digest('hex'),
      tables: tables.length,
      sqliteTables: sqliteTables.map(({ name }) => name),
      objects,
    };
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'sqlite-v0.12.1.sqlite.gz'), compressed);
    await writeFile(
      join(output, 'sqlite-v0.12.1-schema.json'),
      JSON.stringify(schema, null, 2) + '\n',
    );
    console.log(
      `Baseline ${revision}: ${tables.length} app tables, ${sqliteTables.length} SQLite tables, ${objects.length} schema objects.`,
    );
  } finally {
    db.close();
  }
} finally {
  process.chdir(repo);
  await rm(root, { recursive: true, force: true });
}

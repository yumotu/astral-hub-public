import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { duplexPair } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import candidatePackage from '../../package.json' with { type: 'json' };

const repo = fileURLToPath(new URL('../../', import.meta.url));
// Keep the old update channel independent of the database baseline.
const legacyUpdateCommit = '8944951abd1feda86c1e0dfaf2096edfc85b25a4';
const newTablesSince0110 = [
  'assistant_progress_captures',
  'assistant_progress_projects',
  'explore_conversations',
  'explore_highlights',
  'explore_mind_nodes',
  'explore_operations',
];
const baselines = {
  '0.10.0': {
    commit: legacyUpdateCommit,
    expectedTables: [
      ...newTablesSince0110,
      'plugin_packages',
      'plugin_storage',
      'superagent_agenda_calendar',
    ],
  },
  '0.11.0': {
    commit: 'd2c4335449902288f73f33bcd5a0a296e54bc31a',
    expectedTables: newTablesSince0110,
  },
};
const candidateVersion = candidatePackage.version;
const expectedColumns = {};
const suffixes = {
  'mac-arm64': 'mac-arm64.dmg',
  'mac-x64': 'mac-x64.dmg',
  'win-x64': 'win-x64.exe',
  android: 'android-debug.apk',
};
const account = { username: 'candidate-drill', password: randomBytes(24).toString('hex') };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const identifier = (name) => '"' + name.replaceAll('"', '""') + '"';

function inspectDatabase(path, inspect) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(
      db
        .prepare('PRAGMA quick_check')
        .all()
        .map((row) => row.quick_check),
      ['ok'],
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    return inspect(db);
  } finally {
    db.close();
  }
}

function snapshot(db, before) {
  const tables = db
    .prepare(
      "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all();
  return Object.fromEntries(
    tables.map(({ name, sql }) => {
      const table = identifier(name);
      const columns = db.prepare(`PRAGMA table_xinfo(${table})`).all();
      const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
      // Project the original columns so an allowed ADD COLUMN cannot hide row changes.
      const originalColumns = before?.[name]?.columns ?? columns;
      const names = originalColumns.map((column) => identifier(column.name));
      const rows = db
        .prepare(`SELECT ${names.join(', ')} FROM ${table} ORDER BY ${names.join(', ')}`)
        .all();
      return [name, { sql, columns, foreignKeys, rows }];
    }),
  );
}

function verifyMigration(path, before, expectedTables) {
  const after = inspectDatabase(path, (db) => snapshot(db, before));
  assert.deepEqual(
    Object.keys(after).filter((name) => !Object.hasOwn(before, name)),
    expectedTables,
  );
  const addedColumns = {};
  for (const [name, original] of Object.entries(before)) {
    const migrated = after[name];
    assert.ok(migrated, `Missing historical table ${name}`);
    const oldNames = new Set(original.columns.map((column) => column.name));
    const added = migrated.columns.filter((column) => !oldNames.has(column.name));
    if (added.length) addedColumns[name] = added.map((column) => column.name).sort();
    else assert.equal(migrated.sql, original.sql, `Table definition changed for ${name}`);
    assert.deepEqual(
      migrated.columns.filter((column) => oldNames.has(column.name)),
      original.columns,
      `Historical column or primary-key definition changed for ${name}`,
    );
    assert.deepEqual(
      migrated.foreignKeys,
      original.foreignKeys,
      `Foreign keys changed for ${name}`,
    );
    assert.equal(migrated.rows.length, original.rows.length, `Row count changed for ${name}`);
    assert.deepEqual(
      migrated.rows,
      original.rows,
      `Historical row or primary-key values changed for ${name}`,
    );
  }
  assert.deepEqual(addedColumns, expectedColumns);
}

async function closeServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    });
    server.closeAllConnections();
  });
}

async function createOldDatabase(root, options, baselineCommit) {
  const source = join(root, 'baseline-source');
  const archive = join(root, 'baseline.tar');
  await mkdir(source);
  execFileSync(
    'git',
    [
      'archive',
      '--format=tar',
      `--output=${archive}`,
      baselineCommit,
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
  const { createApp } = await import(pathToFileURL(join(source, 'server/index.mjs')));
  const { createAccounts } = await import(pathToFileURL(join(source, 'server/accounts.mjs')));
  const {
    server,
    store: { db },
  } = await createApp(options);
  let owner;
  try {
    const { user } = await createAccounts(db).register(
      { ...account, displayName: 'Migration drill' },
      true,
    );
    const data = JSON.stringify({ text: 'Historical fixture' });
    db.prepare('INSERT INTO records(id, data) VALUES (?, ?)').run('old-record', data);
    db.prepare('INSERT INTO private_records(owner, id, data) VALUES (?, ?, ?)').run(
      'legacy',
      'old-record',
      data,
    );
    db.prepare('INSERT INTO private_records(owner, id, deleted) VALUES (?, ?, 1)').run(
      'legacy',
      'deleted-record',
    );
    db.prepare(
      `INSERT INTO pi_turns(id, owner, conversation_id, input, output, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
    ).run('old-turn', user.id, 'old-chat', 'Question', 'Answer', user.createdAt);
    db.prepare(
      `INSERT INTO investment_research_jobs(owner, kind, code, day, conversation_id,
      prompt_id, missing, status, created_at, updated_at, coverage_version)
      VALUES (?, 'stock', '600000', '2026-12-01', 'old-chat', 'old-prompt', '[]', 'completed', 1, 1, 1)`,
    ).run(user.id);
    owner = user.id;
  } finally {
    await closeServer(server);
  }
  // Let the baseline finish its own startup backfills on the seeded historical rows.
  const settled = await createApp(options);
  await closeServer(settled.server);
  return owner;
}

async function releaseSource(root, version, commit, platforms) {
  const dir = join(root, `release-${version}`);
  await mkdir(dir);
  // Synthetic payloads and provenance exercise the publisher's input contract.
  const verifiedJobs = [
    'web-and-tests',
    'pi-runtime',
    'computer-runtime-linux',
    'android',
    'source-audit',
    'android-sign',
  ];
  if (platforms.length > 1)
    verifiedJobs.push(
      'desktop-macOS',
      'desktop-Windows',
      'computer-runtime-macOS',
      'computer-runtime-Windows',
    );
  const info = { version, commit, verifiedJobs };
  const files = {};
  const sums = [];
  for (const platform of platforms) {
    const name = `Astral-Hub-${version}-${suffixes[platform]}`;
    const content = Buffer.from(`Synthetic ${platform} ${version} update payload\n`);
    const hash = sha256(content);
    await writeFile(join(dir, name), content);
    sums.push(`${hash}  ${name}`);
    files[platform] = { name, content, hash, version, commit };
    if (platform === 'android') {
      info.androidVerification = {
        version,
        commit,
        integrity: true,
        certificateSha256: 'd'.repeat(64),
        schemes: ['v2'],
        apkSha256: hash,
      };
    }
  }
  await writeFile(join(dir, 'build-info.json'), JSON.stringify(info));
  await writeFile(join(dir, 'SHA256SUMS.txt'), sums.join('\n'));
  return { dir, files };
}

async function verifyUpdates(send, owner, root, updatesDir) {
  const { publishUpdates } = await import('../publish-updates.mjs');
  const { updateManifestSchema: legacySchema, newerVersion } = await import(
    pathToFileURL(join(root, 'baseline-source', 'shared', 'app-updates.mjs'))
  );
  const full = await releaseSource(root, '0.10.0', legacyUpdateCommit, Object.keys(suffixes));
  const android = await releaseSource(root, candidateVersion, 'b'.repeat(40), ['android']);
  const { token, user } = (await send('/api/auth/login', { body: account })).json();
  assert.equal(user.id, owner, 'Login must use the migrated account');
  assert.ok(token);
  const auth = { Authorization: `Bearer ${token}` };
  const getRelease = async (query = '', userAgent) =>
    (
      await send('/api/updates' + query, {
        headers: { ...auth, ...(userAgent ? { 'User-Agent': userAgent } : {}) },
      })
    ).json().release;
  const versions = (release) =>
    Object.fromEntries(
      release.assets.map((asset) => [asset.platform, asset.version ?? release.version]),
    );

  await publishUpdates(full.dir, updatesDir);
  const manifestPath = join(updatesDir, 'manifest.json');
  const originalManifest = await readFile(manifestPath);
  const initial = await getRelease();
  legacySchema.parse(initial);
  assert.equal(initial.version, '0.10.0');
  assert.equal(initial.assets.length, 4);
  assert.deepEqual(
    versions(initial),
    Object.fromEntries(Object.keys(suffixes).map((p) => [p, '0.10.0'])),
  );
  console.log('0.10.0 initial publication: all four platforms verified over HTTP.');

  await publishUpdates(android.dir, updatesDir, { platforms: ['android'], merge: true });
  const persisted = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(legacySchema.safeParse(persisted).success, false);
  const expected = { ...full.files, ...android.files };
  const legacyClients = [
    ['Mozilla/5.0 (Linux; Android 16; Pixel; wv)', ['android'], candidateVersion],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/45',
      ['mac-arm64', 'mac-x64'],
      '0.10.0',
    ],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45', ['win-x64'], '0.10.0'],
    ['Unidentified legacy client', ['android'], candidateVersion],
  ];
  for (const [userAgent, platforms, version] of legacyClients) {
    const legacy = legacySchema.parse(await getRelease('', userAgent));
    assert.equal(legacy.version, version);
    assert.deepEqual(legacy.assets.map((asset) => asset.platform), platforms);
    assert.equal(newerVersion(legacy.version, '0.10.0'), platforms.includes('android'));
  }
  console.log('Original 0.10.0 schema accepts the Android, macOS and Windows legacy responses.');
  const mixed = await getRelease('?platform=all');
  assert.equal(mixed.version, candidateVersion);
  assert.equal(mixed.assets.length, 4);
  assert.deepEqual(
    versions(mixed),
    Object.fromEntries(Object.entries(expected).map(([p, f]) => [p, f.version])),
  );
  console.log(`Merged publication: Android ${candidateVersion}, mac-arm64/mac-x64/win-x64 0.10.0.`);

  for (const platform of Object.keys(expected)) {
    const { name, content, hash, version, commit } = expected[platform];
    const release = await getRelease(`?platform=${platform}`);
    assert.equal(release.version, version);
    assert.equal(release.commit, commit);
    assert.equal(release.assets.length, 1);
    const [item] = release.assets;
    assert.deepEqual(
      { platform: item.platform, name: item.name, bytes: item.bytes, sha256: item.sha256 },
      { platform, name, bytes: content.length, sha256: hash },
    );
    const ticket = (
      await send('/api/updates/ticket', { headers: auth, body: { platform, version } })
    ).json();
    assert.match(ticket.path, /^\/api\/updates\/download\/[a-f0-9]{64}$/);
    assert.deepEqual(ticket.asset, item);
    const range = await send(ticket.path, { headers: { Range: 'bytes=0-15' }, status: 206 });
    assert.equal(range.headers['content-range'], `bytes 0-15/${content.length}`);
    assert.deepEqual(range.content, content.subarray(0, 16));
    const download = await send(ticket.path);
    assert.equal(download.content.length, content.length);
    assert.equal(sha256(download.content), hash);
    console.log(
      `${platform}@${version}: platform GET 200, ticket 200, Range 206, full GET 200, SHA-256 ${hash}.`,
    );
  }
  const restorePath = join(updatesDir, 'manifest.rollback.json');
  await writeFile(restorePath, originalManifest, { mode: 0o600 });
  await rename(restorePath, manifestPath);
  assert.deepEqual(legacySchema.parse(await getRelease()), initial);
  const restoredTicket = await send('/api/updates/ticket', {
    headers: auth,
    body: { platform: 'android', version: '0.10.0' },
  });
  const restoredApk = await send(restoredTicket.json().path);
  assert.equal(sha256(restoredApk.content), full.files.android.hash);
  console.log('Manifest rollback: original format restored atomically; Android 0.10.0 digest verified.');
  await send('/api/auth/logout', { headers: auth, method: 'POST' });
}

function requestHTTP(origin, agent) {
  return (path, { body, method = body ? 'POST' : 'GET', headers = {}, status = 200 } = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        new URL(path, origin),
        {
          agent,
          method,
          headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
          signal: AbortSignal.timeout(10_000),
        },
        async (response) => {
          try {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            assert.equal(
              response.statusCode,
              status,
              `${method} ${path.replace(/download\/.+/, 'download/<ticket>')}`,
            );
            const content = Buffer.concat(chunks);
            resolve({
              headers: response.headers,
              content,
              json: () => JSON.parse(content.toString('utf8')),
            });
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
}

async function drill(root, inMemory, baselineVersion) {
  const { commit, expectedTables } = baselines[baselineVersion];
  const options = {
    token: randomBytes(32).toString('hex'),
    dataDir: join(root, 'data'),
    updatesDir: join(root, 'updates'),
    notifications: { start: false },
    dshRemote: { enabled: false, chatEnabled: false },
    startInvestmentScheduler: false,
    startFocusRadar: false,
    startBriefings: false,
    startSuperagentDph: false,
    startPersonalSchedules: false,
  };
  const owner = await createOldDatabase(root, options, commit);
  const database = join(options.dataDir, 'astral.sqlite');
  const before = inspectDatabase(database, (db) => snapshot(db));
  console.log(
    `${baselineVersion} fixture (${commit.slice(0, 7)}): ${Object.keys(before).length} tables, ${Object.values(before).reduce((sum, table) => sum + table.rows.length, 0)} rows.`,
  );
  const { createApp } = await import('../../server/index.mjs');
  const { server } = await createApp(options);
  const agent = new Agent();
  try {
    verifyMigration(database, before, expectedTables);
    console.log(
      `Migration: original rows and primary keys preserved, new tables [${expectedTables.join(', ')}], new columns {}, quick_check ok, foreign_key_check empty.`,
    );
    let origin = 'http://127.0.0.1';
    if (inMemory) {
      // Explicit fallback for sandboxes that prohibit even loopback bind.
      agent.createConnection = () => {
        const [client, peer] = duplexPair();
        peer.remoteAddress = '127.0.0.1';
        server.emit('connection', peer);
        return client;
      };
      console.log('HTTP transport: in-memory socket pair (no TCP listener).');
    } else {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin += `:${server.address().port}`;
      console.log(`HTTP transport: TCP ${origin}.`);
    }
    await verifyUpdates(requestHTTP(origin, agent), owner, root, options.updatesDir);
    verifyMigration(database, before, expectedTables);
  } finally {
    agent.destroy();
    await closeServer(server);
  }
}

const { values } = parseArgs({
  options: {
    baseline: { type: 'string', default: '0.10.0' },
    'in-memory-http': { type: 'boolean', default: false },
  },
});
assert.ok(Object.hasOwn(baselines, values.baseline), 'Supported database baselines: 0.10.0, 0.11.0');
const root = await mkdtemp(join(tmpdir(), 'astral-candidate-deploy-'));
try {
  // This is a standalone process. Import both apps after removing inherited deployment config.
  for (const name of Object.keys(process.env)) {
    if (!['PATH', 'SystemRoot'].includes(name)) delete process.env[name];
  }
  process.env.HOME = root;
  process.env.TMPDIR = root;
  process.chdir(root);
  await drill(root, values['in-memory-http'], values.baseline);
} finally {
  process.chdir(repo);
  await rm(root, { recursive: true, force: true });
  console.log('Drill services closed and temporary files removed.');
}

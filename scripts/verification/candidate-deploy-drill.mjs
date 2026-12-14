import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
  '0.11.1': {
    commit: '9549898eff0c3cb6b408bf6416c92423dc479819',
    expectedTables: [],
    history: true,
  },
  // Keep fixed historical sources, including the 0.12.0 candidate. Checking
  // out the current tree here would accidentally exercise two new databases.
  '0.12.0': {
    commit: 'd1142fbc5507b8e34b16018663f5cbb234f7e7ac',
    expectedTables: [],
    history: true,
  },
  '0.12.1': {
    commit: 'e803a2fd1941845cba6a31bc48fffda019c24ba9',
    expectedTables: [],
    history: true,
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
      '--no-lazy-fetch',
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
  return { owner, createBaseline: createApp };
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

async function prepareChannel(root, updatesDir) {
  const { publishUpdates } = await import('../publish-updates.mjs');
  // A 0.11.1 server already understands mixed channels. Always validate the
  // client projection with the actual 0.10.0 parser, independent of that server.
  const legacyClient = join(root, 'baseline-source', 'legacy-update-client.mjs');
  await writeFile(
    legacyClient,
    execFileSync(
      'git',
      ['--no-lazy-fetch', 'show', legacyUpdateCommit + ':shared/app-updates.mjs'],
      { cwd: repo },
    ),
    { flag: 'wx' },
  );
  const { updateManifestSchema: legacySchema, newerVersion } = await import(
    pathToFileURL(legacyClient)
  );
  const full = await releaseSource(root, '0.10.0', legacyUpdateCommit, Object.keys(suffixes));
  const initial = await publishUpdates(full.dir, updatesDir);
  const manifestPath = join(updatesDir, 'manifest.json');
  const originalManifest = await readFile(manifestPath);
  assert.deepEqual(legacySchema.parse(JSON.parse(originalManifest)), initial);
  return { initial, originalManifest, manifestPath, files: full.files, legacySchema, newerVersion };
}

async function verifyUpdates(send, owner, root, updatesDir, history, channel) {
  const { publishUpdates } = await import('../publish-updates.mjs');
  const { originalManifest, manifestPath, legacySchema, newerVersion } = channel;
  assert.deepEqual(
    await readFile(manifestPath),
    originalManifest,
    'Startup changed the old update channel',
  );
  const android = await releaseSource(root, candidateVersion, 'b'.repeat(40), ['android']);
  const { token, user } = (await send('/api/auth/login', { body: account })).json();
  assert.equal(user.id, owner, 'Login must use the migrated account');
  assert.ok(token);
  const auth = { Authorization: `Bearer ${token}` };
  if (history) await readHistory(send, auth, history);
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

  const initial = await getRelease();
  assert.deepEqual(legacySchema.parse(initial), channel.initial);
  assert.equal(initial.version, '0.10.0');
  assert.equal(initial.assets.length, 4);
  assert.deepEqual(
    versions(initial),
    Object.fromEntries(Object.keys(suffixes).map((p) => [p, '0.10.0'])),
  );
  await verifyOriginalFiles(send, auth, channel.files);
  assert.deepEqual(
    await readFile(manifestPath),
    originalManifest,
    'Reading modified the original manifest',
  );
  console.log(
    '0.10.0 before mixed publication: original manifest bytes, four tickets, ranges and digests verified.',
  );

  await publishUpdates(android.dir, updatesDir, { platforms: ['android'], merge: true });
  const persisted = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(legacySchema.safeParse(persisted).success, false);
  const expected = { ...channel.files, ...android.files };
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
    assert.deepEqual(
      legacy.assets.map((asset) => asset.platform),
      platforms,
    );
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
  assert.equal(sha256(restoredApk.content), channel.files.android.hash);
  console.log(
    'Manifest rollback: original format restored atomically; Android 0.10.0 digest verified.',
  );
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

async function withServer(server, inMemory, run) {
  const agent = new Agent();
  try {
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
    return await run(requestHTTP(origin, agent));
  } finally {
    agent.destroy();
    await closeServer(server);
  }
}

const projectPath = '/api/assistant/project-progress';
async function baselineAccount(send, owner, version, run) {
  assert.equal((await send('/api/health')).json().version, version);
  const { token, user } = (await send('/api/auth/login', { body: account })).json();
  assert.ok(token);
  assert.equal(user.id, owner);
  const headers = { Authorization: `Bearer ${token}` };
  try {
    return await run(headers);
  } finally {
    await send('/api/auth/logout', { headers, method: 'POST' });
  }
}

async function seedHistory(send, owner, channel, version) {
  return baselineAccount(send, owner, version, async (headers) => {
    assert.deepEqual((await send('/api/updates', { headers })).json().release, channel.initial);
    const post = async (path, body) => (await send(path, { headers, body, status: 201 })).json();
    const { project } = await post(projectPath + '/projects', { name: '合成项目' });
    const { item } = await post(projectPath + '/captures', {
      projectId: project.id,
      captureId: randomUUID(),
      title: '合成捕获',
      text: '第一段\n第二段',
    });
    const { conversation } = await post('/api/explore/conversations', {
      relation: 'root',
      title: '合成探索',
      importText: item.text,
    });
    assert.equal(conversation.importText, '第一段\n第二段');
    return { project, item, conversation };
  });
}

async function readHistory(send, headers, { project, item, conversation }) {
  const get = async (path) => (await send(path, { headers })).json();
  const projects = (await get(projectPath)).projects;
  const saved = projects.find((row) => row.id === project.id);
  assert.equal(saved?.name, project.name);
  assert.equal(saved.revision, project.revision);
  const captures = await get(projectPath + '/projects/' + project.id + '/captures');
  assert.deepEqual(captures.items, [item]);
  const card = (await get('/api/explore')).conversations.find((row) => row.id === conversation.id);
  assert.equal(card?.title, conversation.title);
  assert.equal(card.importText, conversation.importText);
  console.log('Historical HTTP reads: project, capture and Explore source verified.');
}

async function verifyOriginalFiles(send, headers, files) {
  for (const [platform, file] of Object.entries(files)) {
    const ticket = (
      await send('/api/updates/ticket', {
        headers,
        body: { platform, version: file.version },
      })
    ).json();
    assert.equal(ticket.asset.sha256, file.hash);
    assert.equal(ticket.asset.platform, platform);
    assert.match(ticket.path, /^\/api\/updates\/download\/[a-f0-9]{64}$/);
    const part = await send(ticket.path, { headers: { Range: 'bytes=0-15' }, status: 206 });
    assert.deepEqual(part.content, file.content.subarray(0, 16));
    assert.equal(sha256((await send(ticket.path)).content), file.hash);
  }
}

async function verifyRestoredServer(send, owner, history, release, version) {
  await baselineAccount(send, owner, version, async (headers) => {
    const current = (await send('/api/updates', { headers })).json().release;
    assert.deepEqual(current, release.initial);
    await readHistory(send, headers, history);
    await verifyOriginalFiles(send, headers, release.files);
    console.log(`Restarted ${version}: four original tickets, ranges and digests verified.`);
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
  const { owner, createBaseline } = await createOldDatabase(root, options, commit);
  const release = await prepareChannel(root, options.updatesDir);
  const history = baselines[baselineVersion].history
    ? await withServer((await createBaseline(options)).server, inMemory, (send) =>
        seedHistory(send, owner, release, baselineVersion),
      )
    : null;
  const database = join(options.dataDir, 'astral.sqlite');
  const before = inspectDatabase(database, (db) => snapshot(db));
  console.log(
    `${baselineVersion} fixture (${commit.slice(0, 7)}): ${Object.keys(before).length} tables, ${Object.values(before).reduce((sum, table) => sum + table.rows.length, 0)} rows.`,
  );
  const databaseObjects = () =>
    inspectDatabase(database, (db) =>
      db
        .prepare(
          `SELECT type, name, tbl_name, sql FROM sqlite_schema
                WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name`,
        )
        .all(),
    );
  const originalObjects = history ? databaseObjects() : null;
  const { createApp } = await import('../../server/index.mjs');
  const { server } = await createApp(options);
  await withServer(server, inMemory, async (send) => {
    assert.equal((await send('/api/health')).json().version, candidateVersion);
    verifyMigration(database, before, expectedTables);
    console.log(
      `Migration: original rows and primary keys preserved, new tables [${expectedTables.join(', ')}], new columns {}, quick_check ok, foreign_key_check empty.`,
    );
    if (history)
      assert.deepEqual(
        databaseObjects(),
        originalObjects,
        `${baselineVersion} schema changed on startup`,
      );
    await verifyUpdates(send, owner, root, options.updatesDir, history, release);
    verifyMigration(database, before, expectedTables);
  });
  if (history) {
    assert.deepEqual(
      databaseObjects(),
      originalObjects,
      `${baselineVersion} schema changed during upgrade`,
    );
    const manifest = join(options.updatesDir, 'manifest.json');
    assert.deepEqual(await readFile(manifest), release.originalManifest);
    await withServer((await createBaseline(options)).server, inMemory, (send) =>
      verifyRestoredServer(send, owner, history, release, baselineVersion),
    );
    verifyMigration(database, before, expectedTables);
    assert.deepEqual(await readFile(manifest), release.originalManifest);
    assert.deepEqual(
      databaseObjects(),
      originalObjects,
      `${baselineVersion} schema changed during rollback`,
    );
    console.log(`${baselineVersion} rollback: original rows, schema and manifest bytes preserved.`);
  }
}

const { values } = parseArgs({
  options: {
    baseline: { type: 'string', default: '0.10.0' },
    'in-memory-http': { type: 'boolean', default: false },
  },
});
assert.ok(
  Object.hasOwn(baselines, values.baseline),
  'Supported database baselines: ' + Object.keys(baselines).join(', '),
);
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

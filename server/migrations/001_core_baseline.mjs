// v0.12.1 core schema. Several pre-versioned releases may have only part of it.
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,data TEXT,deleted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS chat_messages(id TEXT PRIMARY KEY,data TEXT,deleted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS plugins(id TEXT PRIMARY KEY,manifest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS private_records(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT,deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS private_chat(owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT,deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS private_plugins(owner TEXT NOT NULL,id TEXT NOT NULL,manifest TEXT NOT NULL,PRIMARY KEY(owner,id));`);

  db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,bio TEXT NOT NULL DEFAULT '',city TEXT NOT NULL DEFAULT '',password TEXT NOT NULL,role TEXT NOT NULL,space TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_users ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS invitations(hash TEXT PRIMARY KEY,created_by TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,used_by TEXT REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS contacts(a TEXT NOT NULL REFERENCES users(id),b TEXT NOT NULL REFERENCES users(id),requester TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(a,b));
    CREATE TABLE IF NOT EXISTS direct_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL,sender TEXT NOT NULL REFERENCES users(id),recipient TEXT NOT NULL REFERENCES users(id),content TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(sender,id));
    CREATE INDEX IF NOT EXISTS dm_pair ON direct_messages(sender,recipient,seq);
    CREATE TABLE IF NOT EXISTS direct_message_reads(owner TEXT NOT NULL REFERENCES users(id),contact TEXT NOT NULL REFERENCES users(id),seq INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,contact));
    CREATE TABLE IF NOT EXISTS locations(user_id TEXT PRIMARY KEY REFERENCES users(id),latitude REAL NOT NULL,longitude REAL NOT NULL,accuracy REAL NOT NULL,updated_at TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pi_turns(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL,owner TEXT NOT NULL REFERENCES users(id),conversation_id TEXT NOT NULL,input TEXT NOT NULL,output TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(owner,id));
    CREATE INDEX IF NOT EXISTS pi_owner ON pi_turns(owner,conversation_id,seq);`);
  const columns = new Set(
    db
      .prepare('PRAGMA table_info(pi_turns)')
      .all()
      .map((c) => c.name),
  );
  for (const [name, type] of [
    ['project_id', 'TEXT'],
    ['access', 'TEXT'],
    ['tools', 'TEXT'],
    ['thinking', 'TEXT'],
    ['timeline', 'TEXT'],
    ['attachments', 'TEXT'],
    ['artifacts', 'TEXT'],
    ['supplements', 'TEXT'],
    ['execution', 'TEXT'],
  ])
    if (!columns.has(name)) db.exec(`ALTER TABLE pi_turns ADD COLUMN ${name} ${type}`);
  db.exec(
    `CREATE TABLE IF NOT EXISTS pi_jobs(owner TEXT NOT NULL,id TEXT NOT NULL,conversation_id TEXT NOT NULL,project_id TEXT NOT NULL,access TEXT NOT NULL,input TEXT NOT NULL,status TEXT NOT NULL,tools TEXT NOT NULL DEFAULT '[]',error TEXT,created_at TEXT NOT NULL,PRIMARY KEY(owner,id));`,
  );

  db.exec(
    'CREATE TABLE IF NOT EXISTS pi_submission_receipts(owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,id TEXT NOT NULL,input TEXT NOT NULL,PRIMARY KEY(owner,id))',
  );
  db.exec(
    `CREATE TABLE IF NOT EXISTS pi_assistance_conversations(owner TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(owner,id));
     CREATE TABLE IF NOT EXISTS pi_assistance_sources(owner TEXT NOT NULL,id TEXT NOT NULL,source TEXT NOT NULL,PRIMARY KEY(owner,id));
     CREATE TABLE IF NOT EXISTS pi_assistance_parents(owner TEXT NOT NULL,parent_key TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(owner,parent_key));
     CREATE TABLE IF NOT EXISTS pi_assistance_preferences(owner TEXT NOT NULL,parent_key TEXT NOT NULL,ttl_hours INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(owner,parent_key));
     CREATE TABLE IF NOT EXISTS pi_assistance_lifetimes(owner TEXT NOT NULL,id TEXT NOT NULL,last_active INTEGER NOT NULL,retained INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
     CREATE TABLE IF NOT EXISTS pi_assistance_operations(owner TEXT NOT NULL,id TEXT NOT NULL,operation_id TEXT NOT NULL,operation TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','unknown')),started_at INTEGER NOT NULL,PRIMARY KEY(owner,id,operation_id));
     CREATE TABLE IF NOT EXISTS pi_assistance_expirations(owner TEXT NOT NULL,parent_key TEXT NOT NULL,id TEXT NOT NULL,expired_at INTEGER NOT NULL,PRIMARY KEY(owner,parent_key,id));`,
  );

  db.exec(`
    CREATE TABLE IF NOT EXISTS explore_conversations (
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      relation TEXT NOT NULL CHECK (relation IN ('root', 'child', 'divergent', 'branch')),
      parent_id TEXT, source_id TEXT, source_message_id TEXT,
      title TEXT NOT NULL, anchor TEXT NOT NULL, import_text TEXT NOT NULL,
      source_context TEXT NOT NULL, messages TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (owner,id),
      FOREIGN KEY (owner,parent_id) REFERENCES explore_conversations(owner,id) ON DELETE NO ACTION,
      FOREIGN KEY (owner,source_id) REFERENCES explore_conversations(owner,id) ON DELETE NO ACTION
    );
    CREATE TABLE IF NOT EXISTS explore_highlights (
      owner TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      message_id TEXT, quote TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, PRIMARY KEY (owner,id),
      FOREIGN KEY (owner,conversation_id) REFERENCES explore_conversations(owner,id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS explore_mind_nodes (
      owner TEXT NOT NULL, id TEXT NOT NULL, highlight_id TEXT NOT NULL,
      label TEXT NOT NULL, explanation TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (owner,id), UNIQUE (owner,highlight_id),
      FOREIGN KEY (owner,highlight_id) REFERENCES explore_highlights(owner,id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS explore_operations (
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, target_id TEXT NOT NULL, id TEXT NOT NULL, request_key TEXT,
      fingerprint TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER,
      result TEXT, error_status INTEGER, error_message TEXT,
      PRIMARY KEY (owner,id), UNIQUE (owner,kind,request_key)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS explore_pending_operation
    ON explore_operations(owner,kind,target_id) WHERE finished IS NULL;
  `);

  // Keep the legacy receipt so older binaries never copy private data again.
  if (db.prepare('SELECT 1 FROM migrations WHERE name=?').get('private-v1')) return;
  db.exec(`
    INSERT INTO private_records(owner,id,data,deleted)
      SELECT 'legacy',id,data,deleted FROM records WHERE true ON CONFLICT(owner,id) DO NOTHING;
    INSERT INTO private_chat(owner,id,data,deleted)
      SELECT 'legacy',id,data,deleted FROM chat_messages WHERE true ON CONFLICT(owner,id) DO NOTHING;
    INSERT INTO private_plugins(owner,id,manifest)
      SELECT 'legacy',id,manifest FROM plugins WHERE true ON CONFLICT(owner,id) DO NOTHING;
    INSERT INTO migrations(name) VALUES ('private-v1');
  `);
}

import { createHash, randomUUID } from 'node:crypto';
import { fail } from './accounts.mjs';
import {
  projectCaptureCreate,
  projectCaptureCursor,
  projectProgressConfirm,
  projectProgressCreate,
  projectProgressId,
  projectProgressUpdate,
} from '../shared/project-progress.mjs';

const base = '/api/assistant/project-progress';
const capturePageSize = 20;
const initialProgress = { version: '', commit: '', nextStep: '', stages: [] };
const missingProject = () => fail(404, '项目不存在或当前账号无法选择。');
const conflict = () => fail(409, '项目进度已更新，请重新读取后再提交。');

function fromTarget(owner, target) {
  const hash = createHash('sha256').update(JSON.stringify([
    owner, target.origin, target.deviceId ?? target.connectionId ?? null, target.projectId,
  ])).digest('base64url');
  return { id: 'linked-' + hash, name: target.projectName || target.projectId, source: 'existing' };
}

function matches(a, b) {
  return a.version === b.version && a.commit === b.commit;
}

function projectView(identity, row, captureCount = 0) {
  const progress = row ? JSON.parse(row.progress) : initialProgress;
  return {
    ...identity,
    ...progress,
    captureCount,
    configured: !!row,
    revision: row?.revision ?? 0,
    stages: progress.stages.map(({ evidence, confirmation, ...stage }) => {
      const current = evidence.map((entry) => ({
        ...entry,
        matchesCurrent: !!progress.version && !!progress.commit && matches(entry, progress),
      }));
      return {
        ...stage,
        evidence: current,
        verification: current.some(({ matchesCurrent }) => matchesCurrent) ? 'matched' : 'unverified',
        confirmation: confirmation && { ...confirmation, matchesCurrent: matches(confirmation, progress) },
      };
    }),
  };
}

function captureView(row) {
  return {
    id: row.id,
    captureId: row.capture_id,
    projectId: row.project_id,
    title: row.title,
    text: row.text,
    createdAt: row.created_at,
  };
}

export function createProjectProgress(db, { targets, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_progress_projects (
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('manual', 'existing')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      progress TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE TABLE IF NOT EXISTS assistant_progress_captures (
      seq INTEGER PRIMARY KEY,
      owner TEXT NOT NULL,
      capture_id TEXT NOT NULL,
      id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (owner, capture_id),
      UNIQUE (owner, id),
      FOREIGN KEY (owner, project_id) REFERENCES assistant_progress_projects(owner, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS assistant_progress_captures_by_project
      ON assistant_progress_captures (owner, project_id, seq DESC);
  `);
  const projectById = db.prepare('SELECT * FROM assistant_progress_projects WHERE owner=? AND id=?');
  const projectsByOwner = db.prepare('SELECT * FROM assistant_progress_projects WHERE owner=?');
  const insertProject = db.prepare(
    'INSERT INTO assistant_progress_projects (owner,id,name,source,revision,progress) VALUES (?,?,?,?,1,?)',
  );
  const updateProject = db.prepare(
    'UPDATE assistant_progress_projects SET progress=?, revision=revision+1 WHERE owner=? AND id=? AND revision=?',
  );
  const captureByRequest = db.prepare(
    'SELECT * FROM assistant_progress_captures WHERE owner=? AND capture_id=?',
  );
  const insertCapture = db.prepare(
    'INSERT INTO assistant_progress_captures (owner,capture_id,id,project_id,title,text,created_at) VALUES (?,?,?,?,?,?,?)',
  );
  const projectCaptureCount = db.prepare(
    'SELECT count(*) AS count FROM assistant_progress_captures WHERE owner=? AND project_id=?',
  );
  const captureCountsByOwner = db.prepare(
    'SELECT project_id, count(*) AS count FROM assistant_progress_captures WHERE owner=? GROUP BY project_id',
  );
  const latestCaptures = db.prepare(
    'SELECT * FROM assistant_progress_captures WHERE owner=? AND project_id=? ORDER BY seq DESC LIMIT ?',
  );
  const nextCaptures = db.prepare(
    'SELECT * FROM assistant_progress_captures WHERE owner=? AND project_id=? AND seq<? ORDER BY seq DESC LIMIT ?',
  );
  const captureById = db.prepare(
    'SELECT * FROM assistant_progress_captures WHERE owner=? AND project_id=? AND id=?',
  );
  const captureCursor = db.prepare(
    'SELECT seq FROM assistant_progress_captures WHERE owner=? AND project_id=? AND id=?',
  );

  function transaction(run) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function visibleProjects(actor) {
    const visible = new Map();
    for (const target of await targets(actor)) {
      if (!target.projectId) continue;
      const identity = fromTarget(actor.id, target);
      visible.set(identity.id, identity);
    }
    return visible;
  }

  async function getIdentity(actor, id, optional = false) {
    const row = projectById.get(actor.id, id);
    if (row?.source === 'manual') return { id, name: row.name, source: row.source };
    if (id.startsWith('linked-')) {
      const identity = (await visibleProjects(actor)).get(id);
      if (identity) return identity;
    }
    if (!optional) throw missingProject();
  }

  function view(actor, identity) {
    const row = projectById.get(actor.id, identity.id);
    return projectView(identity, row, projectCaptureCount.get(actor.id, identity.id).count);
  }

  async function list(actor) {
    const visible = await visibleProjects(actor);
    const rows = new Map(projectsByOwner.all(actor.id).map((row) => [row.id, row]));
    for (const { id, name, source } of rows.values()) {
      if (source === 'manual') visible.set(id, { id, name, source });
    }
    const counts = new Map(captureCountsByOwner.all(actor.id).map((row) => [row.project_id, row.count]));
    return {
      projects: [...visible.values()]
        .map((identity) => projectView(identity, rows.get(identity.id), counts.get(identity.id)))
        .sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name, 'zh-CN')),
    };
  }

  function create(actor, input) {
    const { name, requestId } = projectProgressCreate.parse(input);
    // A manual project's UUID and immutable name are its creation receipt. Older callers
    // still get a new server-generated ID for every request.
    const identity = { id: requestId ?? randomUUID(), name, source: 'manual' };
    return transaction(() => {
      const existing = requestId && projectById.get(actor.id, requestId);
      if (existing) {
        if (existing.source !== 'manual' || existing.name !== name) throw fail(409, '此创建编号已用于其他项目。');
        return { project: view(actor, identity), replayed: true };
      }
      const count = db.prepare(
        "SELECT count(*) AS count FROM assistant_progress_projects WHERE owner=? AND source='manual'",
      ).get(actor.id).count;
      if (count >= 100) throw fail(409, '当前账号已达到手工项目上限。');
      insertProject.run(actor.id, identity.id, name, identity.source, JSON.stringify(initialProgress));
      return { project: view(actor, identity), replayed: false };
    });
  }

  async function update(actor, id, input) {
    const { revision, ...progress } = projectProgressUpdate.parse(input);
    const identity = await getIdentity(actor, id);
    return transaction(() => {
      const row = projectById.get(actor.id, id);
      if (revision !== (row?.revision ?? 0)) throw conflict();
      const previous = new Map((row ? JSON.parse(row.progress).stages : []).map(
        ({ confirmation, ...stage }) => [stage.id, { stage, confirmation }],
      ));
      const stored = JSON.stringify({
        ...progress,
        stages: progress.stages.map((stage) => {
          const old = previous.get(stage.id);
          const unchanged = old && JSON.stringify(old.stage) === JSON.stringify(stage);
          return { ...stage, confirmation: unchanged ? old.confirmation : null };
        }),
      });
      if (!row) insertProject.run(actor.id, id, identity.name, identity.source, stored);
      else if (stored !== row.progress) updateProject.run(stored, actor.id, id, revision);
      return view(actor, identity);
    });
  }

  async function confirm(actor, id, input) {
    const { revision, stageId } = projectProgressConfirm.parse(input);
    const identity = await getIdentity(actor, id);
    return transaction(() => {
      const row = projectById.get(actor.id, id);
      if (revision !== (row?.revision ?? 0)) throw conflict();
      const progress = row ? JSON.parse(row.progress) : initialProgress;
      const stage = progress.stages.find((entry) => entry.id === stageId);
      if (!stage) throw fail(404, '阶段不存在。');
      if (!stage.confirmation || !matches(stage.confirmation, progress)) {
        stage.confirmation = { at: new Date(now()).toISOString(), version: progress.version, commit: progress.commit };
        updateProject.run(JSON.stringify(progress), actor.id, id, revision);
      }
      return view(actor, identity);
    });
  }

  function replay(row, input) {
    if (row.project_id !== input.projectId || row.title !== input.title || row.text !== input.text) {
      throw fail(409, '此捕获编号已用于不同项目或内容，请核对原记录。');
    }
    return { item: captureView(row), replayed: true };
  }

  // Do not authorize a change of destination while another lookup for the
  // same capture may still commit. Replay a completed write before any 404.
  const checking = new Map();
  async function capture(actor, data) {
    const recorded = captureByRequest.get(actor.id, data.captureId);
    if (recorded) return replay(recorded, data);
    const key = JSON.stringify([actor.id, data.captureId]);
    checking.set(key, (checking.get(key) ?? 0) + 1);
    let identity;
    try {
      identity = await getIdentity(actor, data.projectId, true);
    } finally {
      if (checking.get(key) === 1) checking.delete(key);
      else checking.set(key, checking.get(key) - 1);
    }
    return transaction(() => {
      const previous = captureByRequest.get(actor.id, data.captureId);
      if (previous) return replay(previous, data);
      if (!identity) {
        if (checking.has(key)) throw fail(409, '原提交仍在核对，请稍后重试原请求。');
        return null;
      }
      if (!projectById.get(actor.id, identity.id)) {
        insertProject.run(actor.id, identity.id, identity.name, identity.source, JSON.stringify(initialProgress));
      }
      insertCapture.run(
        actor.id, data.captureId, randomUUID(), identity.id, data.title, data.text, new Date(now()).toISOString(),
      );
      return { item: captureView(captureByRequest.get(actor.id, data.captureId)), replayed: false };
    });
  }

  async function captures(actor, id, before) {
    await getIdentity(actor, id);
    let rows;
    if (before === null) {
      rows = latestCaptures.all(actor.id, id, capturePageSize + 1);
    } else {
      const anchor = captureCursor.get(actor.id, id, projectCaptureCursor.parse(before));
      if (!anchor) throw fail(404, '捕获分页位置不存在。');
      rows = nextCaptures.all(actor.id, id, anchor.seq, capturePageSize + 1);
    }
    return {
      items: rows.slice(0, capturePageSize).map(captureView),
      nextCursor: rows.length > capturePageSize ? rows[capturePageSize - 1].id : null,
    };
  }

  async function handle(req, url, json, actor, body) {
    if (url.pathname === base && req.method === 'GET') {
      json(200, await list(actor));
      return true;
    }
    if (url.pathname === base + '/projects' && req.method === 'POST') {
      const { project, replayed } = create(actor, await body(req));
      json(replayed ? 200 : 201, { project });
      return true;
    }
    if (url.pathname === base + '/captures' && req.method === 'POST') {
      const data = projectCaptureCreate.parse(await body(req, { maxBytes: 32 * 1024 }));
      const result = await capture(actor, data);
      if (result) json(result.replayed ? 200 : 201, { item: result.item });
      else json(404, { code: 'PROJECT_CAPTURE_NOT_WRITTEN', error: '原项目不可用，内容未写入。' });
      return true;
    }
    const detail = /^\/api\/assistant\/project-progress\/projects\/([^/]+)\/captures\/([^/]+)$/.exec(url.pathname);
    if (detail && req.method === 'GET') {
      const projectId = projectProgressId.parse(detail[1]);
      const id = projectCaptureCursor.parse(detail[2]);
      await getIdentity(actor, projectId);
      const row = captureById.get(actor.id, projectId, id);
      if (!row) throw fail(404, '捕获记录不存在或当前账号无法查看。');
      json(200, { item: captureView(row) });
      return true;
    }
    const match = /^\/api\/assistant\/project-progress\/projects\/([^/]+)(?:\/(confirm|captures))?$/.exec(url.pathname);
    if (!match) return false;
    const [, value, action] = match;
    const id = projectProgressId.parse(value);
    if (!action && req.method === 'PATCH') {
      json(200, { project: await update(actor, id, await body(req)) });
    } else if (action === 'confirm' && req.method === 'POST') {
      json(200, { project: await confirm(actor, id, await body(req)) });
    } else if (action === 'captures' && req.method === 'GET') {
      json(200, await captures(actor, id, url.searchParams.get('before')));
    } else {
      return false;
    }
    return true;
  }

  return { handle, list };
}

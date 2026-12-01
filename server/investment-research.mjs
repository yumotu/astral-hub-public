import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { researchSymbol } from './domestic-investment-bundle/core/provider.mjs';
import {
  completedInvestmentResearchTurn,
  generateInvestmentResearchPrompt,
  investmentResearchFields,
  parseInvestmentResearchResult,
} from './investment-research-result.mjs';

const HOUR = 3_600_000;
const ACTIVE = ['pending', 'running'];
const COVERAGE_VERSION = 2;
const INSIGHT_LABELS = ['基本资料', 'Agent 评价', '观察建议'];
const refreshAge = { valuation: HOUR * 24, evaluation: HOUR * 24, watch: HOUR * 24, profile: HOUR * 24 * 30 };
const kindSchema = z.enum(['fund', 'stock']);
const codeSchema = z.string().trim().min(1).max(16);
const asset = z.object({ kind: kindSchema, code: codeSchema }).strict();
const targetSchema = z.object({
  connectionId: z.string().uuid(),
  projectId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:-]+$/),
}).strict();
const submitInput = asset.extend({ target: targetSchema }).strict();
const preferenceInput = z.object({ target: targetSchema.nullable(), automatic: z.boolean() }).strict();
const dayAt = (time) => new Date(time + 8 * HOUR).toISOString().slice(0, 10);
const blocksSubmission = (row, day) => ACTIVE.includes(row?.status) || (row?.day === day && row.coverage_version === COVERAGE_VERSION);
const coveredFields = (missing) => investmentResearchFields([...(missing ?? []), ...INSIGHT_LABELS]);

const jobsSchema = `CREATE TABLE IF NOT EXISTS investment_research_jobs (
  owner TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, day TEXT NOT NULL,
  conversation_id TEXT NOT NULL, prompt_id TEXT NOT NULL, missing TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  transport TEXT NOT NULL DEFAULT 'remote', local_session_id TEXT, coverage_version INTEGER NOT NULL,
  PRIMARY KEY(owner, kind, code, day, coverage_version)
);
CREATE INDEX IF NOT EXISTS investment_research_active ON investment_research_jobs(status, updated_at);`;

function normalize(kind, code) {
  const symbol = researchSymbol(kind, code);
  if (!symbol) throw fail(400, '该标的代码暂不支持在线查询。');
  return symbol;
}

function sourceKey(raw) {
  try {
    const url = new URL(raw.replaceAll('&amp;', '&'));
    return url.host.toLowerCase() + url.pathname + url.search;
  } catch {
    return '';
  }
}

export function createInvestmentResearch(db, { service, remote, local, sessionActive = () => true, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS investment_research_preferences (
    owner TEXT PRIMARY KEY, target TEXT, automatic INTEGER NOT NULL
  );
  ${jobsSchema}
  CREATE TABLE IF NOT EXISTS investment_research_findings (
    owner TEXT NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, label TEXT NOT NULL,
    finding TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(owner, kind, code, label)
  );`);
  if (!db.prepare('PRAGMA table_info(investment_research_jobs)').all().some(({ name }) => name === 'coverage_version')) {
    db.exec('SAVEPOINT investment_research_upgrade');
    try {
      db.exec(`DROP INDEX IF EXISTS investment_research_active;
        ALTER TABLE investment_research_jobs RENAME TO investment_research_jobs_v1;
        ${jobsSchema}
        INSERT INTO investment_research_jobs
        SELECT owner,kind,code,day,conversation_id,prompt_id,missing,status,created_at,updated_at,transport,local_session_id,1
        FROM investment_research_jobs_v1;
        DROP TABLE investment_research_jobs_v1;
        RELEASE investment_research_upgrade;`);
    } catch (error) {
      db.exec('ROLLBACK TO investment_research_upgrade; RELEASE investment_research_upgrade');
      throw error;
    }
  }
  let closed = false;
  const inFlight = new Set(), reconnecting = new Set(), limits = new Map();
  const latest = db.prepare('SELECT * FROM investment_research_jobs WHERE owner=? AND kind=? AND code=? ORDER BY day DESC,coverage_version DESC LIMIT 1');
  const active = db.prepare(`SELECT * FROM investment_research_jobs WHERE status IN ('pending','running') ORDER BY updated_at LIMIT 32`);
  const byId = db.prepare('SELECT * FROM investment_research_jobs WHERE owner=? AND conversation_id=?');
  const native = db.prepare('SELECT state,snapshot FROM dsh_conversations WHERE owner=? AND id=?');
  const action = db.prepare("SELECT state FROM dsh_actions WHERE owner=? AND id=? AND conversation_id=? AND kind='prompt'");
  const mark = db.prepare("UPDATE investment_research_jobs SET status=?,updated_at=? WHERE owner=? AND conversation_id=? AND status IN ('pending','running')");
  const upsert = db.prepare(`INSERT INTO investment_research_findings VALUES(?,?,?,?,?,?) ON CONFLICT(owner,kind,code,label) DO UPDATE SET finding=excluded.finding,updated_at=excluded.updated_at`);
  const currentFindings = db.prepare('SELECT finding,updated_at FROM investment_research_findings WHERE owner=? AND kind=? AND code=? ORDER BY label');
  const currentPrefs = db.prepare('SELECT target,automatic FROM investment_research_preferences WHERE owner=?');
  const originalFields = async (kind, code) => coveredFields((await service.assetResearch(kind, code)).missing);
  const timestamp = (value) => new Date(value).toISOString();

  function preferences(owner) {
    const row = currentPrefs.get(owner);
    const target = row?.target ? JSON.parse(row.target) : null;
    return { target: target && isLocal(owner, target) ? local.target : target, automatic: row?.automatic === 1 };
  }

  function isLocal(owner, target) {
    return local?.ownerId === owner && local.target.connectionId === target.connectionId && local.target.projectId === target.projectId;
  }

  function throttle(owner, method) {
    const stamp = now(), key = `${owner}:${method === 'GET' ? 'read' : 'write'}`;
    const state = limits.get(key);
    if (!state || state.resetAt <= stamp) limits.set(key, { resetAt: stamp + 60_000, count: 1 });
    else if (++state.count > (method === 'GET' ? 180 : 30)) throw fail(429, '投资查证请求较多，请稍后再试。');
    if (limits.size > 1000)
      for (const [id, state] of limits) if (state.resetAt <= stamp) limits.delete(id);
  }

  function complete(row, result) {
    let findings = [];
    if (result.status === 'complete') {
      const { kind, code, missing } = row;
      const seenUrls = new Set(result.evidence.map(sourceKey).filter(Boolean));
      findings = parseInvestmentResearchResult(result.text, { kind, code, missing: JSON.parse(missing) })
        .filter(({ sourceUrl }) => seenUrls.has(sourceKey(sourceUrl)));
    }
    const at = now();
    db.exec('SAVEPOINT investment_research_complete');
    try {
      if (mark.run(result.status === 'complete' && !findings.length ? 'unavailable' : result.status, at, row.owner, row.conversation_id).changes) {
        for (const finding of findings)
          upsert.run(row.owner, row.kind, row.code, finding.label, JSON.stringify(finding), at);
      }
      db.exec('RELEASE investment_research_complete');
    } catch (error) {
      db.exec('ROLLBACK TO investment_research_complete; RELEASE investment_research_complete');
      throw error;
    }
  }

  function reconcile(row, reconnect = false) {
    if (!row || !ACTIVE.includes(row.status)) return;
    const id = row.conversation_id;
    if (row.transport === 'local') {
      if (inFlight.has(id) || reconnecting.has(id)) return;
      if (!row.local_session_id || now() - row.created_at >= 20 * 60_000) {
        mark.run('error', now(), row.owner, id);
        return;
      }
      if (local?.ownerId === row.owner) {
        reconnecting.add(id);
        void local.read({ nativeSessionId: row.local_session_id, promptId: row.prompt_id })
          .then((result) => { if (result && !closed) complete(row, result); })
          .catch(() => {})
          .finally(() => reconnecting.delete(id));
      }
      return;
    }
    const record = native.get(row.owner, id);
    const result = record?.state === 'ready' ? completedInvestmentResearchTurn(JSON.parse(record.snapshot).events, row.prompt_id) : null;
    if (result) return complete(row, result);
    if (inFlight.has(id)) return;
    const receipt = action.get(row.owner, row.prompt_id, id);
    if (now() - row.created_at >= 20 * 60_000 || !receipt || receipt.state === 'rejected') {
      mark.run('error', now(), row.owner, id);
      return;
    }
    if (row.status === 'pending') mark.run('running', now(), row.owner, id);
    if (reconnect && JSON.parse(record?.snapshot ?? '{}').connection !== 'connected' && !reconnecting.has(id)) {
      const actor = remote.actor(row.owner);
      if (!actor) return;
      reconnecting.add(id);
      void remote.refresh(actor, id).catch(() => {}).finally(() => reconnecting.delete(id));
    }
  }

  function view(owner, kind, code, fields, row) {
    const eligible = new Set(fields.map(({ label }) => label));
    const findings = currentFindings.all(owner, kind, code).map(({ finding, updated_at }) => {
      const data = JSON.parse(finding);
      return { ...data, updatedAt: timestamp(updated_at), stale: now() - updated_at >= (refreshAge[data.field] ?? HOUR * 24 * 7) };
    }).filter(({ label }) => eligible.has(label));
    const populated = new Set(findings.filter(({ stale }) => !stale).map(({ label }) => label));
    const missing = fields.filter(({ label }) => !populated.has(label)).map(({ label }) => label);
    const today = dayAt(now());
    const active = ACTIVE.includes(row?.status);
    return {
      findings,
      missing,
      canSubmit: !!missing.length && !blocksSubmission(row, today),
      status: row && (row.day === today || active) ? row.status : findings.length ? 'complete' : 'idle',
      conversationId: row?.conversation_id && native.get(owner, row.conversation_id)?.state === 'ready' ? row.conversation_id : null,
    };
  }

  async function read(owner, kind, rawCode, baselineMissing) {
    const code = normalize(kind, rawCode);
    const fields = baselineMissing ? coveredFields(baselineMissing) : await originalFields(kind, code);
    reconcile(latest.get(owner, kind, code), true);
    return view(owner, kind, code, fields, latest.get(owner, kind, code));
  }

  async function submit(actor, { kind, code: rawCode, target }) {
    const code = normalize(kind, rawCode);
    const fields = await originalFields(kind, code);
    const { id: owner } = actor;
    const old = latest.get(owner, kind, code);
    reconcile(old, true);
    const current = latest.get(owner, kind, code);
    const result = view(owner, kind, code, fields, current);
    const at = now(), day = dayAt(at);
    if (!result.canSubmit) return result;
    const localTarget = isLocal(owner, target);
    try {
      if (localTarget) await local.available();
      else {
        remote.assertLocal(actor, target);
        await remote.available(actor, { ...target, origin: 'remote' });
        remote.assertLocal(actor, target);
      }
    } catch (error) {
      if (error.status === 403) throw error;
      return { ...result, status: 'unavailable' };
    }
    const again = latest.get(owner, kind, code);
    if (blocksSubmission(again, day)) return view(owner, kind, code, fields, again);
    if (!sessionActive(actor)) throw fail(401, '登录已过期，请重新登录后查证。');
    if (db.prepare('SELECT count(*) AS n FROM investment_research_jobs WHERE owner=? AND day=?').get(owner, day).n >= 16 || active.all().length >= 32)
      throw fail(429, 'DPH 查证任务已达上限。');
    if (db.prepare("SELECT count(*) AS n FROM investment_research_jobs WHERE owner=? AND status IN ('pending','running')").get(owner).n >= 4)
      throw fail(429, '当前查证任务较多，请稍后查看。');
    const id = randomUUID(), promptId = randomUUID();
    const text = generateInvestmentResearchPrompt({ kind, code, missing: result.missing });
    db.prepare('INSERT INTO investment_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(owner, kind, code, day, id, promptId, JSON.stringify(result.missing), 'pending', at, at, localTarget ? 'local' : 'remote', COVERAGE_VERSION);
    inFlight.add(id);
    void (async () => {
      try {
        const receipt = localTarget ? await local.submit({ id, promptId, text,
          onSession(nativeSessionId) {
            if (closed || !sessionActive(actor)) throw fail(409, '本次登录已结束。');
            db.prepare('UPDATE investment_research_jobs SET local_session_id=? WHERE owner=? AND conversation_id=?').run(nativeSessionId, owner, id);
          },
        }) : await remote.submit(actor, target, id, promptId, `投资查证 · ${code}`, text);
        if (!closed) mark.run(receipt.state === 'rejected' ? 'error' : 'running', now(), owner, id);
      } catch {
        // A lost admission response may still be followed by observed native events.
      } finally {
        inFlight.delete(id);
        if (!closed) reconcile(byId.get(owner, id));
      }
    })().catch(() => {});
    return view(owner, kind, code, fields, latest.get(owner, kind, code));
  }

  const timer = setInterval(() => {
    for (const row of active.all()) reconcile(row, true);
  }, 6_000);
  timer.unref();
  return {
    read,
    async handle(req, url, json, actor, body) {
      const path = url.pathname;
      if (!['/api/investment/research', '/api/investment/research/preferences', '/api/investment/research/targets'].includes(path)) return false;
      if (!actor?.id || !actor.sessionHash) throw fail(401, '请先登录账号查看 DPH 查证。');
      throttle(actor.id, req.method);
      if (path.endsWith('/preferences')) {
        if (req.method === 'PATCH') {
          const next = preferenceInput.parse(await body(req, { maxBytes: 2048 }));
          if (next.automatic && !next.target) throw fail(400, '请先选择本机 DPH 工作区。');
          if (next.target && !isLocal(actor.id, next.target)) remote.assertLocal(actor, next.target);
          db.prepare('INSERT INTO investment_research_preferences VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET target=excluded.target,automatic=excluded.automatic')
            .run(actor.id, next.target ? JSON.stringify(next.target) : null, Number(next.automatic));
        } else if (req.method !== 'GET') throw fail(405, '不支持该操作。');
        json(200, preferences(actor.id));
      } else if (path.endsWith('/targets')) {
        if (req.method !== 'GET') throw fail(405, '不支持该操作。');
        if (local?.ownerId === actor.id) {
          const online = await local.available().catch(() => false);
          json(200, { targets: [{ ...local.target, online }] });
        }
        else json(200, { targets: await remote.targets(actor) });
      } else if (req.method === 'GET') {
        const { kind, code } = asset.parse(Object.fromEntries(url.searchParams));
        json(200, await read(actor.id, kind, code));
      } else if (req.method === 'POST') {
        json(202, await submit(actor, submitInput.parse(await body(req, { maxBytes: 2048 }))));
      } else throw fail(405, '不支持该操作。');
      return true;
    },
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}

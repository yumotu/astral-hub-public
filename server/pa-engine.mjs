import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { z } from 'zod';
import { digest, fail } from './accounts.mjs';
import { briefingLocalParts, isBriefingTimezone } from '../shared/briefing-timing.mjs';
import {
  planningRequest,
  carryRequest,
  bookedSummary,
  carryState,
  bindPlanDate,
  planAtTime,
  allowedReads,
  calendarBatch,
  candidates,
  changesBetween,
  planWithEvidence,
  referenceKey,
  summarizeSource,
} from '../shared/pa-execution.mjs';
import { rankByGoal } from './pa-tool-loop.mjs';

const id = z.string().uuid();
const revision = z.number().int().positive();
const createSchema = z
  .object({
    id,
    goal: z.string().trim().min(1).max(800),
    mode: z.enum(['local', 'model']).default('local'),
    parentId: id.optional(),
    carryFrom: id.optional(),
    anchor: z
      .object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), zone: z.string().min(1).max(100) })
      .strict()
      .optional(),
    budget: z.number().int().min(5).max(480).optional(),
    focus: z.array(z.object({ title: z.string(), cost: z.number() }).strict()).optional(),
  })
  .strict()
  .refine(
    (input) =>
      !input.carryFrom ||
      (!!input.anchor && !input.parentId && !input.focus && input.mode === 'local'),
  );
const changeSchema = z.object({ revision }).strict();
// The user confirms the entire displayed version. There is no per-item write.
const confirmSchema = changeSchema.extend({ count: z.number().int().min(1).max(12) });
const path = '/api/personal-agent/runs';
const types = ['ready', 'partial'];
const fingerprint = (value) => digest(JSON.stringify(value));
const changed = () => fail(409, '来源或日程已经变化，请重新规划并核对。');
const obsolete = () => fail(409, '这份方案已经更新，请先重新读取。');
const ownerKey = (actor) => 'pa-execution:v1:' + actor.id;
const durableKey = (actor, id) => ownerKey(actor) + ':' + id;
const makeLocal = (at, zone) => briefingLocalParts(at, zone);

// Runs live outside legacy sync namespaces. Store revision markers and opaque
// references, never copies of calendar notes, observed titles or prompts sent
// to the model. Rebuild visible evidence under the current actor on each read.
export function createPaEngine(db, { agenda, projection, complete, now = Date.now }) {
  const jobs = new Map();
  const find = db.prepare('SELECT data,deleted FROM private_records WHERE owner=? AND id=?');
  const insert = db.prepare('INSERT INTO private_records(owner,id,data) VALUES(?,?,?)');
  const update = db.prepare(
    "UPDATE private_records SET data=? WHERE owner=? AND id=? AND deleted=0 AND json_extract(data,'$.revision')=?",
  );
  const session = db.prepare('SELECT 1 FROM sessions WHERE user_id=? AND hash=? AND expires>?');
  const currentZone = db.prepare('SELECT timezone FROM personal_briefing_schedules WHERE owner=?');
  function zone(actor) {
    const v = currentZone.get(actor.id)?.timezone;
    return isBriefingTimezone(v) ? v : 'Asia/Shanghai';
  }
  function authorized(actor) {
    if (!actor?.sessionHash || !session.get(actor.id, actor.sessionHash, now()))
      throw fail(401, '请重新登录。');
  }
  function atomic(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      db.exec('COMMIT');
      return value;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function get(actor, id, optional = false) {
    const row = find.get(ownerKey(actor), id);
    if (!row && optional) return null;
    if (!row || row.deleted) throw fail(row ? 410 : 404, '这份方案不存在或已清理。');
    return JSON.parse(row.data);
  }
  function save(actor, run, patch) {
    const next = { ...run, ...patch, revision: run.revision + 1, updatedAt: now() };
    if (!update.run(JSON.stringify(next), ownerKey(actor), run.id, run.revision).changes)
      throw obsolete();
    return next;
  }
  function observe(actor, run, kind) {
    const entries =
      kind === 'agenda'
        ? agenda.list(actor.id)
        : projection.readForPlanning(actor, kind, new Date(now()).toISOString());
    return summarizeSource(kind, entries, run.request.date, !!run.request.focus);
  }
  function revalidate(actor, run) {
    if (run.zone !== zone(actor)) throw changed();
    const sources = {};
    for (const [kind, stamp] of Object.entries(run.stamps)) {
      try {
        sources[kind] = observe(actor, run, kind);
      } catch {
        throw fail(503, '暂时无法重新核对来源，请稍后重新读取。');
      }
      if (fingerprint(sources[kind]) !== stamp) throw changed();
    }
    return sources;
  }
  function summary(run) {
    const { id, revision, goal, request, zone, mode, createdAt, updatedAt, stage, attempt } = run;
    const status = run.status === 'running' && run.expiresAt <= now() ? 'interrupted' : run.status;
    const sources = Object.fromEntries(
      run.tools.map((kind) => [
        kind,
        {
          state: run.stamps[kind] ? 'ok' : run.failures.includes(kind) ? 'failed' : 'pending',
          reads: run.reads[kind] ?? 0,
        },
      ]),
    );
    return {
      id,
      revision,
      goal,
      request,
      zone,
      mode,
      createdAt,
      updatedAt,
      status,
      stage,
      attempt,
      sources,
      model: run.model,
      parentId: run.base?.id ?? null,
      carryFrom: run.carryFrom,
      bookedMinutes: run.receipt?.used,
    };
  }
  function view(actor, run) {
    const current = zone(actor);
    const local = makeLocal(now(), current);
    const source = run.carryFrom && find.get(ownerKey(actor), run.carryFrom);
    const out = carryState(
      planAtTime(summary(run), local, current, run.firstStart),
      source?.data && JSON.parse(source.data),
    );
    if (out.status === 'confirmed') {
      const active = new Map(agenda.list(actor.id).map((i) => [i.id, i]));
      return {
        ...out,
        receipt: {
          ...run.receipt,
          items: run.receipt.ids.map((id) => {
            const item = active.get(id);
            return item
              ? { id, title: item.title, date: item.date, time: item.time, revision: item.revision }
              : { id, archived: true };
          }),
        },
      };
    }
    if (!types.includes(out.status)) return out;
    let obs;
    try {
      obs = revalidate(actor, run);
    } catch (e) {
      if (e.status === 409) return { ...out, status: 'stale' };
      throw e;
    }
    const plan = planWithEvidence(run.request, run.started, obs, run.order);
    // Older persisted plans did not record their first start.
    if (!run.firstStart && plan.slots.length) {
      const checked = planAtTime(out, local, current, plan.slots[0].start);
      if (checked.status === 'stale') return checked;
    }
    let comparison = null;
    if (run.base) {
      const rows = candidates(obs, run.request);
      const old = {
        used: run.base.used,
        slots: run.base.keys
          .map((key) => rows.find((r) => referenceKey(r) === key))
          .filter(Boolean),
      };
      comparison = { ...changesBetween(old, plan), budget: run.base.budget };
    }
    return { ...out, plan, comparison };
  }
  function requireRoom(actor) {
    const count = db
      .prepare(
        "SELECT count(*) AS n FROM private_records WHERE owner=? AND deleted=0 AND json_extract(data,'$.status')='running' AND json_extract(data,'$.expiresAt')>?",
      )
      .get(ownerKey(actor), now()).n;
    if (count >= 2 || jobs.size >= 32) throw fail(429, '还有方案正在规划，请稍后再试。');
    // Retired ids stay reserved, including after an old confirmation is pruned.
    db.prepare(
      `UPDATE private_records SET deleted=1,data=NULL WHERE owner=? AND id IN (
      SELECT id FROM private_records WHERE owner=? AND deleted=0 AND json_extract(data,'$.status')!='running'
      ORDER BY json_extract(data,'$.updatedAt') DESC,rowid DESC LIMIT -1 OFFSET 79
    )`,
    ).run(ownerKey(actor), ownerKey(actor));
  }
  function make(actor, input) {
    const hash = fingerprint(input);
    const prior = get(actor, input.id, true);
    if (prior) {
      if (prior.hash !== hash) throw fail(409, '该请求编号已用于另一份方案。');
      return { run: prior };
    }
    let parent,
      base,
      tools,
      order = [],
      stamps = {},
      reads = {};
    const current = zone(actor);
    const started = makeLocal(now(), current);
    if (input.parentId) {
      parent = get(actor, input.parentId);
      if (
        parent.status !== 'ready' ||
        parent.mode !== input.mode ||
        !input.budget ||
        parent.zone !== current
      )
        throw changed();
      const original = view(actor, parent);
      if (original.status !== 'ready') throw changed();
      base = {
        id: parent.id,
        budget: parent.request.budget,
        used: original.plan.used,
        keys: original.plan.slots.map(referenceKey),
      };
      tools = parent.tools;
      order = parent.order;
      stamps = parent.stamps;
      reads = parent.reads;
    } else if (input.mode === 'model' && !complete)
      throw fail(503, '模型辅助未启用，可以选择本地规划。');
    let goal = parent?.goal ?? input.goal;
    let request;
    try {
      if (input.carryFrom) {
        ({ goal, request } = carryRequest(input, get(actor, input.carryFrom), started));
      } else request = planningRequest(input, started, parent);
    } catch (e) {
      if (input.carryFrom) {
        if (e.status) throw e;
        throw fail(409, e.message);
      }
      throw fail(400, e.message);
    }
    try {
      request = bindPlanDate(request, input, started, current);
    } catch (e) {
      throw fail(409, e.message);
    }
    if (request.date < started.date) throw changed();
    const allowed = request.focus ? ['agenda'] : allowedReads(goal);
    tools ??= input.mode === 'local' ? allowed : ['agenda', 'task'];
    const run = {
      id: input.id,
      hash,
      revision: 1,
      status: 'running',
      stage: 'observe',
      createdAt: now(),
      updatedAt: now(),
      goal,
      mode: input.mode,
      started,
      zone: current,
      request,
      allowed,
      tools,
      stamps,
      failures: [],
      reads,
      expiresAt: now() + 55000,
      attempt: 1,
      model: parent?.model ?? (input.mode === 'model' ? 'pending' : 'off'),
      order,
      base,
      carryFrom: input.carryFrom ?? parent?.carryFrom,
    };
    requireRoom(actor);
    insert.run(ownerKey(actor), input.id, JSON.stringify(run));
    return { run, start: true };
  }

  function launch(actor, initial) {
    const key = durableKey(actor, initial.id);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
    jobs.set(key, controller);
    let run = initial;
    function current() {
      signal.throwIfAborted();
      authorized(actor);
      if (get(actor, run.id).revision !== run.revision) throw obsolete();
      if (now() >= run.expiresAt) throw obsolete();
    }
    async function solve() {
      await yieldToRequests();
      current();
      const observed = revalidate(actor, run);
      const missing = new Set();
      const read = async (names) => {
        const tools = [...new Set([...run.tools, ...names])];
        const reads = { ...run.reads };
        for (const name of names) {
          if (observed[name] || missing.has(name)) continue;
          current();
          reads[name] = (reads[name] ?? 0) + 1;
          try {
            observed[name] = observe(actor, run, name);
          } catch {
            missing.add(name);
          }
        }
        const stamps = Object.fromEntries(
          Object.entries(observed).map(([k, v]) => [k, fingerprint(v)]),
        );
        run = save(actor, run, {
          tools,
          reads,
          stamps,
          failures: [...missing],
          stage: 'prioritize',
        });
        await yieldToRequests();
        current();
      };
      await read(run.tools);
      let order = run.order;
      let model = run.model;
      if (model === 'pending') {
        try {
          order = await rankByGoal({
            goal: run.goal,
            request: run.request,
            allowed: run.allowed,
            observed,
            missing,
            read,
            signal,
            current: () => {
              current();
              revalidate(actor, run);
            },
            complete: (messages, limits) => complete(messages, { ...limits, owner: actor.id }),
          });
          model = 'used';
        } catch (e) {
          current();
          if (e.status === 409 || e.status === 401) throw e;
          model = 'failed';
        }
      }
      current();
      run = save(actor, run, { model, order, stage: 'verify' });
      await yieldToRequests();
      current();
      const verified = revalidate(actor, run);
      const plan = planWithEvidence(run.request, run.started, verified, order);
      run = save(actor, run, {
        firstStart: plan.slots[0]?.start,
        status: missing.size || model === 'failed' ? 'partial' : 'ready',
        stage: 'done',
      });
    }
    void solve()
      .catch((e) => {
        if (controller.signal.aborted) return;
        // A later action (notably cancel) owns its revision. Never overwrite it.
        if (get(actor, run.id, true)?.revision === run.revision)
          save(actor, run, {
            status: e.status === 409 ? 'stale' : 'interrupted',
            stage: 'stopped',
          });
      })
      .finally(() => {
        if (jobs.get(key) === controller) jobs.delete(key);
      });
  }

  function change(actor, run, action, args) {
    if (
      action === 'confirm' &&
      run.receipt?.fromRevision === args.revision &&
      run.receipt.ids.length === args.count
    )
      return { run };
    if (run.revision !== args.revision) throw obsolete();
    const state = summary(run).status;
    if (action === 'cancel') {
      if (state === 'cancelled') return { run };
      if (!['running', 'interrupted', 'partial', 'ready'].includes(state)) throw obsolete();
      return { run: save(actor, run, { status: 'cancelled', stage: 'stopped' }), abort: true };
    }
    if (action === 'retry') {
      if (!['partial', 'interrupted'].includes(state)) throw obsolete();
      if (view(actor, run).status === 'stale') throw changed();
      requireRoom(actor);
      revalidate(actor, run);
      return {
        run: save(actor, run, {
          status: 'running',
          stage: 'observe',
          attempt: run.attempt + 1,
          started: makeLocal(now(), run.zone),
          firstStart: undefined,
          expiresAt: now() + 55000,
          failures: [],
          model: run.model === 'failed' ? 'pending' : run.model,
        }),
        start: true,
        abort: true,
      };
    }
    if (state !== 'ready') throw changed();
    const visible = view(actor, run);
    if (visible.status !== 'ready') throw changed();
    if (visible.plan.slots.length !== args.count) throw obsolete();
    let events;
    try {
      events = calendarBatch(run.request, makeLocal(now(), run.zone), visible.plan, () =>
        crypto.randomUUID(),
      );
    } catch (e) {
      throw fail(409, e.message);
    }
    // The surrounding BEGIN IMMEDIATE includes all inserts and the receipt.
    // A quota failure on even the final event rolls everything back.
    // Claim only on confirmation. A sibling preview on a different date may
    // see the same empty calendar, so its calendar fingerprint alone is insufficient.
    if (run.carryFrom) {
      const source = get(actor, run.carryFrom);
      if (!source.receipt || source.receipt.continuedBy) throw changed();
      save(actor, source, { receipt: { ...source.receipt, continuedBy: run.id } });
    }
    const ids = events.map((event) => agenda.create(actor.id, event).id);
    return {
      run: save(actor, run, {
        status: 'confirmed',
        receipt: {
          ids,
          fromRevision: args.revision,
          at: now(),
          ...bookedSummary(run.request, visible.plan),
        },
      }),
    };
  }

  return {
    async handle(req, url, json, actor, body) {
      if (url.pathname !== path && !url.pathname.startsWith(path + '/')) return false;
      authorized(actor);
      const [key, action, ...rest] = url.pathname.slice(path.length + 1).split('/');
      if (rest.length || url.search || (!key && action))
        throw fail(400, '方案路径或筛选条件无效。');
      if (key) id.parse(key);
      if (req.method === 'GET' && !action) {
        if (key) json(200, { run: view(actor, get(actor, key)) });
        else {
          const rows = db
            .prepare(
              "SELECT data FROM private_records WHERE owner=? AND deleted=0 ORDER BY json_extract(data,'$.updatedAt') DESC,rowid DESC LIMIT 80",
            )
            .all(ownerKey(actor));
          const current = zone(actor);
          const local = makeLocal(now(), current);
          const history = rows.map((r) => JSON.parse(r.data));
          const byId = new Map(history.map((run) => [run.id, run]));
          json(200, {
            runs: history.map((run) =>
              carryState(
                planAtTime(summary(run), local, current, run.firstStart),
                byId.get(run.carryFrom),
              ),
            ),
            modelAvailable: !!complete,
          });
        }
        return true;
      }
      if (req.method !== 'POST' || (key && !['confirm', 'retry', 'cancel'].includes(action)))
        throw fail(405, '不支持此方案操作。');
      const input = await body(req, { maxBytes: 8192 });
      const parsed = (
        !key ? createSchema : action === 'confirm' ? confirmSchema : changeSchema
      ).parse(input);
      const outcome = atomic(() => {
        authorized(actor);
        return !key ? make(actor, parsed) : change(actor, get(actor, key), action, parsed);
      });
      if (outcome.abort) jobs.get(durableKey(actor, key))?.abort();
      if (outcome.start) launch(actor, outcome.run);
      json(outcome.start ? 202 : 200, { run: view(actor, outcome.run) });
      return true;
    },
    close() {
      for (const control of jobs.values()) control.abort();
      jobs.clear();
    },
  };
}

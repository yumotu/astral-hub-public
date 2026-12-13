import { maxActiveItems, agendaCapacity } from '../../shared/agenda-capacity.mjs';
import {
  planningRequest,
  carryRequest,
  bookedSummary,
  carryState,
  bindPlanDate,
  planAtTime,
  allowedReads,
  summarizeSource,
  planWithEvidence,
  calendarBatch,
  changesBetween,
} from '../../shared/pa-execution.mjs';

const base = '/api/personal-agent/runs';
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });
const fail = (status, error) => reply({ error }, status);
const local = () => {
  const now = new Date();
  return {
    date: new Intl.DateTimeFormat('sv-SE').format(now),
    time: new Intl.DateTimeFormat('sv-SE', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now),
  };
};

// One in-memory ledger per demo session, sharing the same agenda as the calendar.
// Use the production solver, but never perform network I/O or invoke a model.
export function createDemoPlanning(agenda, collect, clock = local) {
  const runs = new Map();
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const summary = (entry) =>
    carryState(
      planAtTime(
        { ...entry.run, bookedMinutes: entry.run.receipt?.used },
        clock(),
        zone(),
        entry.plan.slots[0]?.start,
      ),
      runs.get(entry.run.carryFrom)?.run,
    );
  function observe(goal, { date, focus }) {
    const entries = focus ? {} : collect();
    return Object.fromEntries(
      (focus ? ['agenda'] : allowedReads(goal)).map((k) => [
        k,
        summarizeSource(
          k,
          k === 'agenda' ? [...agenda.values()] : (entries[k] ?? []),
          date,
          !!focus,
        ),
      ]),
    );
  }
  function view(entry) {
    const { stamp, plan, comparison } = entry;
    const run = summary(entry);
    if (run.status === 'confirmed') {
      return {
        ...run,
        receipt: {
          ...run.receipt,
          items: run.receipt.ids.map((id) => {
            const item = agenda.get(id);
            if (!item) return { id, archived: true };
            const { title, time, date, revision } = item;
            return { id, title, time, date, revision };
          }),
        },
      };
    }
    if (run.status !== 'ready') return run;
    if (JSON.stringify(observe(run.goal, run.request)) !== stamp)
      return { ...run, status: 'stale' };
    return { ...run, plan, comparison };
  }
  return (path, method, body) => {
    if (path !== base && !path.startsWith(base + '/')) return;
    const [key, action, ...extra] = path.slice(base.length + 1).split('/');
    if (extra.length) return fail(400, '方案路径无效。');
    const entry = runs.get(key);
    if (key && !entry) return fail(404, '没有找到该方案。');
    if (method === 'GET' && !action)
      return reply(
        entry
          ? { run: view(entry) }
          : {
              runs: [...runs.values()].reverse().slice(0, 80).map(summary),
              modelAvailable: false,
            },
      );
    if (method !== 'POST') return fail(405, '不支持此操作。');
    if (!key) {
      const { id, goal, mode = 'local', budget, parentId, carryFrom } = body;
      if (
        carryFrom &&
        (!body.anchor ||
          parentId ||
          body.focus ||
          mode !== 'local' ||
          (budget !== undefined && (!Number.isInteger(budget) || budget < 5 || budget > 480)))
      )
        return fail(400, '续排参数无效。');
      if (!id || typeof goal !== 'string' || !goal.trim() || goal.length > 800)
        return fail(400, '请填写有效目标。');
      if (mode !== 'local') return fail(503, '演示仅支持本地规划。');
      const signature = JSON.stringify([
        id,
        goal,
        mode,
        budget,
        parentId,
        { focus: body.focus, anchor: body.anchor, carryFrom },
      ]);
      const prior = runs.get(id);
      if (prior)
        return signature === prior.signature
          ? reply({ run: view(prior) })
          : fail(409, '方案编号已使用。');
      const parent = runs.get(parentId);
      if (
        parentId &&
        (!parent ||
          view(parent).status !== 'ready' ||
          !Number.isInteger(budget) ||
          budget < 5 ||
          budget > 480)
      )
        return fail(409, '请核对原方案与时间。');
      const started = clock();
      let title = parent?.run.goal ?? goal;
      let request;
      try {
        if (carryFrom) {
          const source = runs.get(carryFrom)?.run;
          if (!source) return fail(404, '请核对原方案。');
          ({ goal: title, request } = carryRequest(body, source, started));
        } else request = planningRequest(body, started, parent?.run);
      } catch (e) {
        return fail(carryFrom ? 409 : 400, e.message);
      }
      try {
        request = bindPlanDate(request, body, started, zone());
      } catch (e) {
        return fail(409, e.message);
      }
      const sources = observe(title, request);
      const plan = planWithEvidence(request, started, sources);
      const run = {
        id,
        goal: title,
        parentId: parentId ?? null,
        carryFrom: carryFrom ?? parent?.run.carryFrom,
        mode,
        model: 'off',
        request,
        stage: 'done',
        status: 'ready',
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        zone: zone(),
        sources: Object.fromEntries(
          Object.keys(sources).map((key) => [key, { state: 'ok', reads: 1 }]),
        ),
      };
      const comparison = parent
        ? { ...changesBetween(parent.plan, plan), budget: parent.run.request.budget }
        : null;
      const record = { signature, stamp: JSON.stringify(sources), run, plan, comparison };
      runs.set(id, record);
      return reply({ run: view(record) }, 202);
    }
    const { run, plan } = entry;
    if (
      action === 'confirm' &&
      run.receipt &&
      run.receipt.fromRevision === body.revision &&
      run.receipt.ids.length === body.count
    )
      return reply({ run: view(entry) });
    if (run.revision !== body.revision || run.status !== 'ready')
      return fail(409, '这份方案已更新。');
    if (action === 'cancel') run.status = 'cancelled';
    else if (action === 'confirm') {
      if (view(entry).status !== 'ready' || body.count !== plan.slots.length)
        return fail(409, '来源或日程已经变化，请重新规划并核对。');
      if (agenda.size + body.count > maxActiveItems) return reply(agendaCapacity, 409);
      let items;
      try {
        items = calendarBatch(run.request, clock(), plan, () => crypto.randomUUID());
      } catch (e) {
        return fail(409, e.message);
      }
      const at = new Date().toISOString();
      for (const item of items)
        agenda.set(item.id, { ...item, done: false, revision: 1, createdAt: at, updatedAt: at });
      if (run.carryFrom) {
        const source = runs.get(run.carryFrom).run;
        source.receipt.continuedBy = run.id;
        source.revision++;
        source.updatedAt = Date.now();
      }
      run.receipt = {
        fromRevision: run.revision,
        at: Date.now(),
        ids: items.map((i) => i.id),
        ...bookedSummary(run.request, plan),
      };
      run.status = 'confirmed';
    } else return fail(405, '不支持此操作。');
    run.revision++;
    run.updatedAt = Date.now();
    return reply({ run: view(entry) });
  };
}

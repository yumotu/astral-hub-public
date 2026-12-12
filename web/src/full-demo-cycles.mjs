import { cycleOccurrence } from '../../shared/cycle-timing.mjs';
import {
  cycleCreateSchema, cycleUpdateSchema, cycleRevisionSchema, cycleRunSchema,
} from '../../shared/cycle-input.mjs';
import { createPersonalDemoState, reducePersonalDemo } from '../../shared/superagent-demo.mjs';

const live = new Set(['waiting_user', 'queued', 'running', 'reserved', 'dispatching']);
const reply = (value, status = 200) => Response.json(value, { status });
const fail = (status, error) => reply({ error }, status);
const nextRun = plan => {
  const at = plan.enabled && cycleOccurrence(plan, Date.now(), 1)?.at;
  return at ? new Date(at).toISOString() : null;
};

// Per router, never scheduled in the background. Only an explicit /run makes
// a simulated report. The PA task map owns subsequent approvals and stops.
export function createDemoCycles(dataset, tasks, agendaItems) {
  let state = createPersonalDemoState(dataset);
  const creations = new Map(), merged = new Set();
  for (const plan of state.plans) {
    plan.nextRunAt = nextRun(plan);
    // The offline workspace has its own goals, not the legacy fixture IDs.
    plan.goalId = null;
    if (plan.authorization?.expiresAt) {
      const duration = Date.parse(plan.authorization.expiresAt) - state.now;
      plan.authorization.expiresAt = new Date(Date.now() + duration).toISOString();
    }
  }
  function reportFor(plan) {
    const header = '本期已完成（本地演示）。';
    if (plan.template === 'agenda') {
      const items = [...agendaItems.values()].filter(item => !item.done);
      const sample = items.slice(0, 3).map(item => item.title).join('、');
      return header + (sample ? '待办与日程共 ' + items.length + ' 项，包括' + sample + '。' : '暂无待处理日程。');
    }
    if (plan.template === 'review')
      return header + '已有 ' + state.runs.slice(1).filter(r => r.status === 'succeeded').length + ' 份已完成的历史报告。';
    if (plan.template === 'workspace')
      return header + '演示区文件包括 ' + Object.keys(state.workspaceFiles).slice(0, 3).join('、') + '。';
    return header + '已模拟运行「' + plan.name + '」，没有调用模型或外部设备。';
  }
  function synchronize() {
    for (const run of state.runs) {
      if (!live.has(run.status)) continue;
      const task = tasks.get(run.taskId);
      if (!task) continue;
      run.status = task.status;
      run.authorizationRequired = !!task.authorizationRequest;
      run.summary = task.report || '';
      run.attention = task.attention || '';
    }
    for (const plan of state.plans) {
      plan.activeRunId = state.runs.find(r => r.planId === plan.id && live.has(r.status))?.id ?? null;
    }
    return state.runs;
  }
  function apply(action) {
    state.now = Date.now() - 1000;
    state.tasks = [...tasks.values()];
    state = reducePersonalDemo(state, action);
    for (const task of state.tasks) tasks.set(task.id, task);
    synchronize();
  }
  function route(path, method, body, url) {
    const match = /^\/api\/superagent\/cycles(?:\/([^/]+)(?:\/(run|revoke))?)?$/.exec(path);
    if (!match) return;
    const [, id, action] = match;
    synchronize();
    if (path === '/api/superagent/cycles/reports' && method === 'GET') {
      const cursors = url.searchParams.getAll('before');
      if (cursors.length !== 1 || !cursors[0]) return fail(400, '请选择上一页的运行记录。');
      const anchor = state.runs.findIndex(run => run.id === cursors[0]);
      if (anchor === -1) return fail(404, '历史记录已变化，请返回最近运行。');
      const runs = state.runs.slice(anchor + 1, anchor + 51);
      return reply({ runs, nextReport: state.runs.length > anchor + 51 ? runs[49].id : null });
    }
    if (!id && method === 'GET') {
      const target = url.searchParams.get('run');
      const runs = state.runs.slice(0, 50);
      if (target && !runs.some(run => run.id === target)) {
        const requested = state.runs.find(run => run.id === target);
        if (!requested) return fail(404, '周期报告不存在。');
        runs.push(requested);
      }
      const nextReport = state.runs.length > 50 ? runs[49].id : null;
      const waiting = state.runs.filter(run => run.status === 'waiting_user');
      const visible = new Set(runs.map(run => run.id));
      const olderWaiting = waiting.filter(run => !visible.has(run.id));
      return reply({ plans: state.plans, runs, nextReport, templates: state.templates,
        waitingCount: waiting.length, olderWaiting });
    }
    const lookup = key => state.plans.find(p => p.id === key);
    const existing = id && lookup(id);
    if (id && !existing) return fail(404, '计划不存在。');
    if (method === 'POST' && action === 'run') {
      const request = cycleRunSchema.safeParse(body);
      if (!request.success) return fail(400, '请提供运行编号。');
      const slot = 'manual:' + request.data.id;
      const previous = state.runs.find(run => run.planId === id && run.slot === slot);
      if (previous) return reply({ run: previous }, 202);
      const key = id + ':' + slot;
      if (existing.activeRunId || merged.has(key)) {
        merged.add(key);
        return reply({ run: { merged: true } }, 202);
      }
      apply({ type: 'run', planId: id });
      const run = state.runs[0];
      run.slot = slot;
      run.usage = {};
      const task = tasks.get(run.taskId);
      if (run.status === 'succeeded') {
        run.summary = reportFor(existing);
        task.report = run.summary;
      }
      // The demo has no corresponding Pi transcript to navigate to.
      run.conversationId = null;
      task.conversationId = null;
      return reply({ run }, 202);
    }
    if (id && ((!action && method === 'DELETE') || (action === 'revoke' && method === 'POST'))) {
      const check = cycleRevisionSchema.safeParse(body);
      if (!check.success) return fail(400, '缺少有效版本。');
      if (existing.revision !== body.revision) return fail(409, '计划已更新，请刷新后重试。');
      apply({ type: action || 'delete', planId: id });
      return reply(action ? { plan: lookup(id) } : { id, archived: true });
    }
    if (action || method !== (id ? 'PATCH' : 'POST')) return fail(405, '此操作不适用。');
    let input = body;
    if (existing) {
      const patch = cycleUpdateSchema.safeParse(body);
      if (!patch.success) return fail(400, '计划修改内容无效。');
      if (existing.revision !== body.revision) return fail(409, '计划已更新，请刷新后重试。');
      const { revision, ...fields } = patch.data;
      const base = cycleCreateSchema.safeParse(Object.fromEntries(
        Object.keys(cycleCreateSchema.shape).map(key => [key, existing[key]]),
      ));
      if (!base.success) return fail(400, '请核对演示计划配置。');
      input = { ...base.data, ...fields };
    }
    const parsed = cycleCreateSchema.safeParse(input);
    if (!parsed.success) return fail(400, '请核对计划、日期和执行目标。');
    const plan = parsed.data;
    if (!id) {
      const signature = JSON.stringify(plan);
      if (lookup(plan.id) || creations.has(plan.id)) {
        if (!lookup(plan.id) || creations.get(plan.id) !== signature) return fail(409, '计划编号已被使用。');
        return reply({ plan: lookup(plan.id) }, 201);
      }
      if (state.plans.length >= 50) return fail(409, '每个账号最多保留50条周期计划。');
    }
    const nextRunAt = nextRun(plan);
    if (plan.enabled && !nextRunAt) return fail(400, '请按计划时区选择未来时间。');
    if (existing && !plan.enabled && existing.enabled && existing.activeRunId)
      apply({ type: 'pause', planId: id, nextRunAt: null });
    apply({ type: 'save', plan: { ...plan, pendingAt: null, nextRunAt } });
    const saved = lookup(plan.id);
    if (existing) saved.revision = existing.revision + 1;
    else creations.set(plan.id, JSON.stringify(plan));
    return reply({ plan: saved }, id ? 200 : 201);
  }
  return { route, synchronize };
}

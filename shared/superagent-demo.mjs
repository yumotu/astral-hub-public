import { parseComputerAuthorization } from './computer-authorization.mjs';

export function createPersonalDemoState(dataset) {
  return { ...structuredClone(dataset), now: Date.parse(dataset.generatedAt), sequence: 0 };
}
const live = new Set(['reserved', 'dispatching', 'queued', 'running', 'waiting_user']);
function endRun(state, run, status, summary) {
  Object.assign(run, { status, summary, attention: '', authorizationRequired: false });
  const task = state.tasks.find((t) => t.id === run.taskId);
  if (task)
    Object.assign(task, {
      status,
      report: summary,
      attention: '',
      progress: status === 'succeeded' ? 100 : task.progress,
      authorizationRequest: undefined,
      revision: (task.revision ?? 1) + 1,
      updatedAt: new Date(state.now).toISOString(),
    });
}
function clearLease(state, plan) {
  const grant = plan.backgroundLeaseId;
  plan.backgroundLeaseId = null;
  plan.authorization = null;
  for (const task of state.tasks)
    if (task.authorization?.grantId === grant) {
      task.authorization = { ...task.authorization, active: false, revoked: true };
    }
  for (const run of state.runs)
    if (run.planId === plan.id && live.has(run.status))
      endRun(state, run, 'cancelled', '后台授权已撤销，本期停止，不重放。');
}
function execution(state, task) {
  return {
    task,
    execution: {
      sessionId: 'demo-native-' + task.id,
      readonly: task.origin === 'dph',
      usage: { turns: 1, inputTokens: 760, outputTokens: 120 },
      messages: [
        { id: '1', role: 'user', text: task.input || task.title },
        { id: '5', role: 'assistant', text: task.report },
      ],
      tools: [
        {
          id: 'workspace',
          name: 'personal_workspace',
          status: 'completed',
          output: JSON.stringify({
            readOnly: true,
            path: 'changes.csv',
            text: state.workspaceFiles['changes.csv'],
          }),
        },
      ],
    },
  };
}
export function reducePersonalDemo(previous, action) {
  const state = structuredClone(previous);
  state.sequence++;
  state.now += 1000;
  const plan = state.plans.find((p) => p.id === action.planId);
  if (action.type === 'run' && plan) {
    if (state.runs.some((r) => r.planId === plan.id && live.has(r.status))) return state;
    const computer = plan.target.kind === 'computer';
    const needs =
      computer &&
      (plan.target.access !== 'read' || plan.target.execute) &&
      !(
        plan.authorization?.active &&
        (!plan.authorization.expiresAt || Date.parse(plan.authorization.expiresAt) > state.now)
      );
    const id = 'demo-run-' + state.sequence,
      taskId = 'demo-task-' + state.sequence;
    const run = {
      id,
      planId: plan.id,
      title: plan.name,
      taskId,
      conversationId: taskId,
      origin: computer ? 'computer' : plan.target.runtime === 'DPH' ? 'dph' : 'server',
      status: needs ? 'waiting_user' : 'succeeded',
      summary: needs ? '' : '本期已完成。核对了演示文件与变更清单，下一步检查会议材料。',
      attention: needs ? '需要这条周期计划的独立后台授权。' : '',
      authorizationRequired: needs,
      scheduledAt: new Date(state.now).toISOString(),
      usage: needs ? {} : { turns: 1, inputTokens: 760, outputTokens: 120 },
    };
    const task = {
      id: taskId,
      title: plan.name,
      input: plan.prompt,
      runtime: computer ? 'Remote' : (plan.target.runtime ?? 'Pi'),
      origin: run.origin,
      conversationId: taskId,
      status: run.status,
      report: run.summary,
      attention: run.attention,
      revision: 1,
      progress: needs ? 0 : 100,
      updatedAt: run.scheduledAt,
      ...(computer ? { deviceId: plan.target.deviceId, projectId: plan.target.projectId } : {}),
      ...(needs
        ? {
            authorizationRequest: {
              taskId,
              deviceId: plan.target.deviceId,
              projectId: plan.target.projectId,
              access: plan.target.access,
              execute: plan.target.execute,
              backgroundPlanId: plan.id,
              reason: '计划要求修改项目文件，需独立后台授权；即时任务租约不能复用。',
            },
          }
        : computer
          ? { authorization: plan.authorization }
          : {}),
    };
    state.runs.unshift(run);
    state.tasks.unshift(task);
    if (run.origin === 'dph') state.executions[task.id] = execution(state, task);
    return state;
  }
  if (action.type === 'pause' && plan) {
    plan.enabled = !plan.enabled;
    if ('nextRunAt' in action) plan.nextRunAt = action.nextRunAt;
    plan.revision++;
    for (const run of state.runs)
      if (run.planId === plan.id && live.has(run.status))
        endRun(state, run, 'cancelled', '计划暂停，本期已停止。');
    return state;
  }
  if (action.type === 'revoke' && plan) {
    clearLease(state, plan);
    plan.revision++;
    return state;
  }
  if (action.type === 'delete' && plan) {
    clearLease(state, plan);
    state.plans = state.plans.filter((p) => p.id !== plan.id);
    return state;
  }
  if (action.type === 'save') {
    const prior = state.plans.find((p) => p.id === action.plan.id);
    if (prior) {
      const keys = [
        'prompt',
        'template',
        'target',
        'cadence',
        'date',
        'time',
        'weekday',
        'timezone',
        'dstPolicy',
        'goalId',
        'conversationId',
        'historyCount',
      ];
      if (keys.some((k) => JSON.stringify(prior[k]) !== JSON.stringify(action.plan[k])))
        clearLease(state, prior);
      Object.assign(prior, action.plan, {
        authorization: prior.authorization,
        backgroundLeaseId: prior.backgroundLeaseId,
        revision: prior.revision + 1,
      });
    } else
      state.plans.unshift({
        ...action.plan,
        authorization: null,
        backgroundLeaseId: null,
        revision: 1,
      });
    return state;
  }
  if (action.type === 'authorize') {
    const task = state.tasks.find((t) => t.id === action.taskId),
      decision = parseComputerAuthorization(action.text);
    if (!task || !decision) return state;
    const linked = task.authorizationRequest?.backgroundPlanId;
    const target = state.plans.find((p) => p.id === linked);
    if (decision.action === 'revoke') {
      const matches = state.plans.filter(
        (p) => p.backgroundLeaseId && p.backgroundLeaseId === task.authorization?.grantId,
      );
      for (const p of matches) clearLease(state, p);
      task.authorization = task.authorization
        ? { ...task.authorization, active: false, revoked: true }
        : null;
      return state;
    }
    if (!task.authorizationRequest) return state;
    const authorization = {
      grantId: 'demo-grant-' + state.sequence,
      scope: decision.scope,
      expiresAt: decision.minutes
        ? new Date(state.now + decision.minutes * 60000).toISOString()
        : null,
      active: decision.scope !== 'once',
      revoked: false,
    };
    if (target && decision.scope !== 'once') {
      target.authorization = authorization;
      target.backgroundLeaseId = authorization.grantId;
      target.revision++;
    }
    // A periodic plan gets its own background lease. The composer's instant
    // lease bar must never list it; revoking happens on the plan card.
    task.authorization = target && decision.scope !== 'once' ? null : authorization;
    const run = state.runs.find((r) => r.taskId === task.id);
    if (run) endRun(state, run, 'succeeded', '授权已记录，本期文档整理完成。');
    else
      Object.assign(task, {
        status: 'succeeded',
        authorizationRequest: undefined,
        report: '本次操作完成。',
      });
    return state;
  }
  if (action.type === 'delegate') {
    const task = {
      id: 'demo-delegation-' + state.sequence,
      title: action.text.slice(0, 40),
      input: action.text,
      runtime: action.runtime,
      origin:
        action.runtime === 'Remote' ? 'computer' : action.runtime === 'DPH' ? 'dph' : 'server',
      conversationId: 'demo-delegation-' + state.sequence,
      status: 'succeeded',
      report: '已核对演示工作区，存在两项变更，会议材料仍需确认。',
      revision: 2,
      progress: 100,
      updatedAt: new Date(state.now).toISOString(),
    };
    if (action.runtime === 'Remote') {
      task.deviceId = state.computer.deviceId;
      task.projectId = state.computer.projectId;
      if (action.access === 'edit' || action.execute) {
        task.status = 'waiting_user';
        task.progress = 0;
        task.report = '';
        task.attention = '需要电脑权限。';
        task.authorizationRequest = {
          taskId: task.id,
          access: action.access,
          execute: !!action.execute,
          deviceId: task.deviceId,
          projectId: task.projectId,
          reason: action.reason,
        };
      }
    }
    state.tasks.unshift(task);
    if (task.origin === 'dph') state.executions[task.id] = execution(state, task);
    return state;
  }
  return state;
}

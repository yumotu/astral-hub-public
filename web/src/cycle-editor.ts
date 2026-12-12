import type { CyclePlan } from './SuperAgentCycles';

export type CycleDraft = Pick<CyclePlan,
  'id' | 'name' | 'template' | 'prompt' | 'cadence' | 'time' | 'date' | 'weekday' |
  'timezone' | 'dstPolicy' | 'target' | 'goalId' | 'conversationId' | 'enabled' | 'historyCount'>;

export function cycleState(plan: Pick<CyclePlan, 'enabled' | 'cadence' | 'nextRunAt' | 'activeRunId' | 'pendingAt'>) {
  if (!plan.enabled) return '已暂停';
  if (plan.cadence !== 'once' || plan.nextRunAt) return '已启用';
  return plan.activeRunId ? '执行中' : plan.pendingAt ? '待运行' : '已结束';
}

// Historical server targets with no runtime were Pi. A new create defaults to DPH.
export function cycleFields(plan: CyclePlan): CycleDraft {
  const { id, name, template, prompt, cadence, time, date, weekday, timezone, dstPolicy,
    target, goalId, conversationId, enabled, historyCount } = plan;
  return {
    id, name, template, prompt, cadence, time, date, weekday, timezone, dstPolicy,
    target: target.kind === 'server' ? { ...target, runtime: target.runtime ?? 'Pi' } : target,
    goalId, conversationId, enabled, historyCount,
  };
}

export function canConfirmCycle(original: CyclePlan, current: CyclePlan, action: 'delete' | 'revoke') {
  if (original.id !== current.id || original.revision !== current.revision) return false;
  return action === 'delete' || (!!original.authorization?.active && !!current.authorization?.active &&
    original.backgroundLeaseId === current.backgroundLeaseId);
}

export function cycleTargetValue(target: CycleDraft['target']) {
  if (target.kind === 'computer') return target.deviceId + ':' + target.projectId;
  return (target.runtime === 'DPH' ? 'dph:' : 'server:') + (target.projectId ?? '');
}

export function hasCycleTarget(
  target: CycleDraft['target'],
  dph: { projectId?: string } | null,
  projects: { id: string }[],
  computers: { deviceId: string; projectId: string }[],
) {
  if (target.kind === 'computer')
    return computers.some(c => c.deviceId === target.deviceId && c.projectId === target.projectId);
  if (!target.projectId) return true;
  return target.runtime === 'DPH' ? dph?.projectId === target.projectId : projects.some(p => p.id === target.projectId);
}

// Rebase only on explicit choice. Frequency and its date/weekday belong together,
// and the selected execution target includes its own permissions.
export function rebaseCycle(base: CyclePlan, local: CycleDraft, latest: CyclePlan) {
  if (latest.id !== local.id || base.id !== local.id || latest.revision <= base.revision)
    throw new Error('计划版本不匹配，请重新读取。');
  const original = cycleFields(base);
  const next = cycleFields(latest);
  const copy = <K extends keyof CycleDraft>(key: K) => {
    if (local[key] !== original[key]) next[key] = local[key];
  };
  for (const key of ['name', 'prompt', 'time', 'timezone', 'goalId', 'conversationId'] as const) copy(key);
  if (local.cadence !== original.cadence || local.date !== original.date || local.weekday !== original.weekday) {
    next.cadence = local.cadence;
    next.date = local.date;
    next.weekday = local.weekday;
  }
  const a = local.target, b = original.target;
  if (cycleTargetValue(a) !== cycleTargetValue(b) || (a.kind === 'computer' && b.kind === 'computer' &&
      (a.access !== b.access || a.execute !== b.execute))) next.target = a;
  return next;
}

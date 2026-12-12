import test from 'node:test';
import assert from 'node:assert/strict';
import { canConfirmCycle, cycleFields, cycleState, cycleTargetValue, hasCycleTarget, rebaseCycle } from '../web/src/cycle-editor.ts';

const plan = {
  id: 'p', name: '周报', template: 'custom', prompt: '原提示', cadence: 'weekly', date: null,
  weekday: 3, time: '10:00', timezone: 'Asia/Shanghai', dstPolicy: 'shift-forward-first',
  target: { kind: 'server', projectId: 'P1' }, enabled: true, historyCount: 3, goalId: null,
  conversationId: null, revision: 1, backgroundLeaseId: 'internal', nextRunAt: 'hidden',
};

test('a confirmation cannot silently follow a newer plan or a different active grant', () => {
  const opened = { ...plan, authorization: { active: true } };
  for (const action of ['delete', 'revoke']) {
    assert.equal(canConfirmCycle(opened, { ...opened }, action), true);
    assert.equal(canConfirmCycle(opened, { ...opened, id: 'other' }, action), false);
    assert.equal(canConfirmCycle(opened, { ...opened, revision: 2, prompt: '改说明' }, action), false);
  }
  assert.equal(canConfirmCycle(opened, { ...opened, backgroundLeaseId: 'new' }, 'revoke'), false);
  assert.equal(canConfirmCycle(opened, { ...opened, authorization: null }, 'revoke'), false);
});

test('a spent one-off is distinct from a paused, scheduled or still running plan', () => {
  const spent = { ...plan, cadence: 'once', nextRunAt: null };
  assert.equal(cycleState(spent), '已结束');
  assert.equal(cycleState({ ...spent, enabled: false }), '已暂停');
  assert.equal(cycleState({ ...spent, activeRunId: 'a' }), '执行中');
  assert.equal(cycleState({ ...spent, pendingAt: 'time' }), '待运行');
  assert.equal(cycleState({ ...spent, nextRunAt: 'future' }), '已启用');
});

test('cycle form preserves legacy Pi and never substitutes a DPH project with the same name or ID', () => {
  const copy = cycleFields(plan);
  assert.equal(copy.target.runtime, 'Pi');
  assert.equal(cycleTargetValue(copy.target), 'server:P1');
  assert.equal(hasCycleTarget(copy.target, { projectId: 'P1' }, [], []), false);
  assert.equal(hasCycleTarget(copy.target, null, [{ id: 'P1' }], []), true);
  assert.equal(hasCycleTarget({ ...copy.target, runtime: 'DPH' }, { projectId: 'P2' }, [{ id: 'P1' }], []), false);
  assert.equal(hasCycleTarget({ ...copy.target, projectId: null }, null, [], []), true);
  assert.equal('revision' in copy || 'backgroundLeaseId' in copy || 'nextRunAt' in copy, false);
  assert.equal(plan.target.runtime, undefined);
});

test('computer target needs the exact device and project; an intentional permission edit stays with that target', () => {
  const target = { kind: 'computer', deviceId: 'a', projectId: 'p', access: 'read', execute: false };
  assert.equal(hasCycleTarget(target, null, [], [{ deviceId: 'a', projectId: 'q' }, { deviceId: 'b', projectId: 'p' }]), false);
  assert.equal(hasCycleTarget(target, null, [], [target]), true);
  const old = { ...plan, target };
  const local = { ...cycleFields(old), target: { ...target, access: 'edit' } };
  const merged = rebaseCycle(old, local, { ...old, revision: 2, target: { ...target, deviceId: 'b' } });
  assert.deepEqual(merged.target, local.target);
});

test('cycle revision reconciliation retains local edits and respects remote scheduling, pause and target changes', () => {
  const local = { ...cycleFields(plan), prompt: '本机修改' };
  const newer = { ...plan, prompt: '服务器修改', time: '13:00', enabled: false, revision: 2,
    target: { kind: 'server', runtime: 'DPH', projectId: 'D2' } };
  assert.deepEqual(rebaseCycle(plan, local, newer), { ...cycleFields(newer), prompt: '本机修改' });
  assert.equal(newer.prompt, '服务器修改');
  const once = { ...local, cadence: 'once', date: '2035-01-01' };
  const edited = rebaseCycle(plan, once, { ...newer, weekday: 4, cadence: 'daily' });
  assert.equal(edited.date, once.date);
  assert.equal(edited.cadence, 'once');
  assert.equal(edited.weekday, once.weekday);
  for (const invalid of [plan, { ...newer, id: 'other' }])
    assert.throws(() => rebaseCycle(plan, local, invalid), /版本不匹配/);
});

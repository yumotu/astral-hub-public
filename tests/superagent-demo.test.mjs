import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSuperagentDemoData } from '../scripts/demo/generate-superagent-demo-data.mjs';
import { createPersonalDemoState, reducePersonalDemo } from '../shared/superagent-demo.mjs';
test('personal demo data is deterministic, synthetic and shared with the real DPH workspace', () => {
  const a = generateSuperagentDemoData(),
    b = generateSuperagentDemoData();
  assert.deepEqual(a, b);
  assert.equal(a.plans.length, 5);
  assert.equal(Object.keys(a.workspaceFiles).length, 4);
  assert.match(a.workspaceFiles['README.md'], /CORAL-42/);
  assert.equal(a.account.displayName, '演示访客');
  assert.ok(!JSON.stringify(a).includes('@qq.com'));
  assert.ok(a.plans.some((p) => p.authorization?.active));
  assert.ok(a.tasks.some((t) => t.authorizationRequest?.backgroundPlanId));
});
test('offline cycles preserve each target origin and pause/resume do not clear authorization', () => {
  let s = createPersonalDemoState(generateSuperagentDemoData());
  const lease = s.plans.find((p) => p.authorization?.active),
    read = s.plans.find((p) => p.target.access === 'read');
  const original = structuredClone(lease.authorization);
  s = reducePersonalDemo(s, { type: 'pause', planId: lease.id });
  s = reducePersonalDemo(s, { type: 'pause', planId: lease.id });
  assert.deepEqual(s.plans.find((p) => p.id === lease.id).authorization, original);
  s = reducePersonalDemo(s, { type: 'run', planId: read.id });
  assert.equal(s.runs[0].origin, 'computer');
  assert.equal(s.runs[0].status, 'succeeded');
  const dph = s.plans.find((p) => p.target.runtime === 'DPH');
  s = reducePersonalDemo(s, { type: 'run', planId: dph.id });
  assert.equal(s.runs[0].origin, 'dph');
  assert.ok(s.executions[s.runs[0].taskId]);
});
test('offline waiting -> caregiver grant -> revoke updates the same plan, run and task', () => {
  let s = createPersonalDemoState(generateSuperagentDemoData());
  const task = s.tasks.find((t) => t.authorizationRequest),
    planId = task.authorizationRequest.backgroundPlanId;
  s = reducePersonalDemo(s, { type: 'authorize', taskId: task.id, text: '授权两小时' });
  assert.equal(s.runs.find((r) => r.taskId === task.id).status, 'succeeded');
  assert.ok(s.plans.find((p) => p.id === planId).authorization.active);
  assert.ok(!s.tasks.find((t) => t.id === task.id).authorizationRequest);
  // A background grant belongs to the plan only; it never becomes an instant lease.
  assert.equal(s.tasks.find((t) => t.id === task.id).authorization, null);
  s = reducePersonalDemo(s, { type: 'revoke', planId });
  assert.equal(s.plans.find((p) => p.id === planId).authorization, null);
  assert.equal(s.plans.find((p) => p.id === planId).backgroundLeaseId, null);
  s = reducePersonalDemo(s, { type: 'run', planId });
  assert.equal(s.runs[0].status, 'waiting_user');
  assert.equal(s.runs[0].origin, 'computer');
});

test('generated conversation includes user questions, delegation and linked reports without repeated demo prefixes', () => {
  const data = generateSuperagentDemoData();
  assert.equal(data.chatMessages.filter((m) => m.role === 'user').length, 2);
  assert.ok(data.chatMessages.some((m) => m.state === 'delegated'));
  for (const message of data.chatMessages) {
    assert.doesNotMatch(message.text, /^演示数据[：:]/);
    if (message.taskId) assert.ok(data.tasks.some((t) => t.id === message.taskId));
  }
  for (const task of data.tasks) {
    assert.doesNotMatch(task.report, /^演示数据[：:]/);
    if (task.authorizationRequest)
      assert.doesNotMatch(task.authorizationRequest.reason, /^演示数据[：:]/);
  }
});

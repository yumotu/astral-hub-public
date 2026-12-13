import assert from 'node:assert/strict';
import test from 'node:test';
import { activityState, conversationState, verifyDelegation } from '../web/src/pa-agentcore.ts';

const at = '2026-12-12T12:00:00Z';

test('PA distinguishes the expected task from a command id or an unrelated grant request', () => {
  const original = { id: 'task', status: 'waiting_user', authorizationRequest: { taskId: 'task' } };
  assert.equal(verifyDelegation('task', original), original);
  for (const receipt of [
    null,
    undefined,
    {},
    { id: 'task' },
    { ...original, id: 'decision' },
    { ...original, authorizationRequest: { taskId: 'different' } },
  ]) {
    assert.throws(() => verifyDelegation('task', receipt), /委派回执与原任务不符/);
  }
});
const task = (id, status, extra = {}) => ({
  id,
  status,
  input: '问题' + id,
  createdAt: at,
  conversationId: 'demo',
  ...extra,
});
const delivery = (id, status, receipt) => ({
  payload: { id, conversationId: 'demo', input: '问题' + id },
  status,
  createdAt: at,
  receipt,
});
const project = (feed, rows = [], history = []) => conversationState('demo', history, feed, rows);
const view = (conversation, delegations = [], notes = []) =>
  activityState(conversation, delegations, notes);

test('PA activity never crosses conversations or reveals unmatched receipt data', () => {
  const wrong = task('a', 'running', { conversationId: 'other', input: '另一段对话' });
  const foreign = { ...delivery('x', 'held'), payload: { id: 'x', conversationId: 'other' } };
  const invalid = [
    delivery('a', 'accepted', { task: wrong }),
    delivery('b', 'accepted', { task: task('other', 'done') }),
  ];
  const projected = project([wrong], [foreign, ...invalid]);
  assert.equal(projected.currentTurn, undefined);
  assert.deepEqual(projected.observed, []);
  assert.deepEqual([...projected.knownTurns], ['a', 'b']);
  assert.deepEqual(
    view(projected).open.map((i) => i.label),
    ['发送结果待核对', '发送结果待核对'],
  );
  assert.ok(!JSON.stringify(view(projected)).includes('另一段对话'));
  assert.deepEqual(view(conversationState(undefined, [], [wrong], invalid)).open, []);
});

test('accepted, executing, result and persisted history occupy one message identity', () => {
  const receipt = delivery('a', 'accepted', { task: task('a', 'accepted') });
  const initial = project([], [receipt]);
  assert.equal(view(initial).primary.label, '等待执行');
  assert.equal(initial.sendingRows.length, 0);
  assert.equal(initial.remainingTasks.length, 1);
  const active = task('a', 'running', { output: '进行中' });
  const next = project([active], [receipt]);
  assert.equal(next.turns.length, 1);
  assert.equal(next.remainingTasks.length, 0);
  assert.deepEqual(next.observed, ['a']);
  assert.equal(view(next).primary.label, '正在执行');
  const completed = view(project([task('a', 'done')], [receipt]));
  assert.equal(completed.open.length, 0);
  assert.equal(completed.recent[0].label, '已完成');
  const restored = project([active], [receipt], [{ ...active, output: '最终答复' }]);
  assert.equal(restored.currentTurn, undefined);
  assert.equal(restored.turns[0].turn.output, '最终答复');
  assert.deepEqual(
    view(restored).recent.map((i) => i.label),
    ['已有回复'],
  );
  assert.equal(view(restored).open.length, 0);
});

test('unknown delivery takes priority, blocked rows do not animate as sending, history releases them', () => {
  const rows = [delivery('a', 'unknown'), delivery('b', 'queued')];
  const first = view(project([task('c', 'running')], rows));
  assert.deepEqual(
    first.open.map((i) => i.phase),
    ['attention', 'working', 'waiting'],
  );
  assert.equal(first.needsAction, 1);
  assert.equal(first.primary.id, 'a');
  const second = project([], rows, [{ id: 'a', input: '问题a', output: '已回复', createdAt: at }]);
  assert.deepEqual(second.observed, ['a']);
  assert.equal(view(second).primary.label, '排队中');
  assert.equal(view(second).needsAction, 0);
});

test('the same delegation awaiting its original receipt is counted once, separate from a Pi turn', () => {
  const pending = { id: 'abc', state: 'unknown', text: '核对委派', createdAt: at };
  const delegation = {
    id: 'abc',
    title: '执行',
    status: 'waiting_user',
    authorizationRequest: { reason: 'private' },
  };
  const conversation = project([
    task('abc', 'running', { thinking: 'private', uiRequests: [{ status: 'pending' }] }),
  ]);
  const first = view(conversation, [delegation], [pending]);
  assert.equal(first.needsAction, 2);
  assert.deepEqual(
    first.open.map((i) => i.target),
    ['turn', 'receipt'],
  );
  assert.equal(first.open[0].label, '等待你的回复');
  assert.ok(!JSON.stringify(first).includes('private'));
  const next = view(null, [delegation], [{ ...pending, state: undefined }]);
  assert.deepEqual(
    next.open.map((i) => i.label),
    ['待你确认'],
  );
});

test('held, rejected, interrupted and unknown tasks never show a successful result', () => {
  const snapshot = view(
    project([task('1', 'interrupted')], [delivery('2', 'held'), delivery('3', 'rejected')]),
    [
      { id: '4', title: '任务', status: 'unknown' },
      { id: '5', title: '其它', status: 'future-state' },
    ],
  );
  assert.equal(snapshot.needsAction, 5);
  assert.equal(snapshot.recent.length, 0);
  assert.ok(snapshot.open.every((item) => item.phase === 'attention'));
});

test('activity history is bounded without hiding unresolved actions', () => {
  const tasks = Array.from({ length: 16 }, (_, i) =>
    task(String(i), i % 2 === 0 ? 'done' : 'queued'),
  );
  const { open, recent } = view(project(tasks));
  assert.equal(open.length, 8);
  assert.equal(recent.length, 6);
  assert.deepEqual(view(project([])), { open: [], recent: [], needsAction: 0, primary: undefined });
});

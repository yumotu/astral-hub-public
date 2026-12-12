import test from 'node:test';
import assert from 'node:assert/strict';
import { manualFeedback, manualRequests } from '../web/src/cycle-receipts.ts';

test('manual run resumption is scoped to server, actor and plan with stale acknowledgments ignored', t => {
  const rows = new Map();
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => rows.get(key), setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key),
  } });
  t.after(() => prev ? Object.defineProperty(globalThis, 'sessionStorage', prev) : delete globalThis.sessionStorage);
  const first = manualRequests('local', 'u1');
  const id = first.begin('p1');
  assert.equal(rows.size, 1);
  assert.deepEqual([...rows.values()], [id]);
  for (const [server, user] of [['local', 'u2'], ['local', ''], ['other', 'u1']])
    assert.equal(manualRequests(server, user).read('p1'), undefined);
  const resumed = manualRequests('local', 'u1');
  assert.equal(resumed.read('p2'), undefined);
  assert.equal(resumed.begin('p1'), id);
  resumed.finish('p1', id);
  assert.equal(rows.size, 0);
  const next = resumed.begin('p1');
  assert.notEqual(next, id);
  first.finish('p1', id);
  assert.equal(manualRequests('local', 'u1').read('p1'), next);
});

test('HTTP 202 alone never confirms dispatch, mismatched reports do not clear the pending key', () => {
  const base = { planId: 'p', id: 'run', slot: 'manual:nonce', status: 'failed' };
  const feedback = item => manualFeedback(item, 'p', 'nonce');
  for (const item of [undefined, {}, { ...base, planId: 'other' }, { ...base, slot: 'manual:other' },
    { ...base, status: 'unfamiliar' }, { ...base, id: '' }]) assert.throws(() => feedback(item), /不匹配/);
  assert.match(feedback({ merged: true }).message, /已合并/);
  for (const [status, text] of Object.entries({
    failed: '失败', cancelled: '停止', succeeded: '已完成', unknown: '待核对', queued: '排队',
    reserved: '已登记', waiting_user: '需要你确认', dispatching: '正在投递', running: '正在执行',
  })) {
    const out = feedback({ ...base, status });
    assert.ok(out.message.includes(text));
    assert.equal(out.resolved, status !== 'unknown');
  }
});

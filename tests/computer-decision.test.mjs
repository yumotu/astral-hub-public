import assert from 'node:assert/strict';
import test from 'node:test';
import { submitComputerDecision } from '../web/src/computer-decision.ts';

const target = {
  id: 'job', deviceId: 'mac', projectId: 'work', revision: 3, status: 'queued',
  authorization: { active: true, backgroundPlanId: 'plan', grantId: 'grant' },
};
const updated = { ...target, revision: 4, status: 'running' };
const input = { id: 'one-decision', taskId: target.id, revision: 3, text: '撤销授权' };
const conflict = Object.assign(new Error('stale'), { status: 409 });

test('a queued task becoming active allows one revoke of the unchanged grant with its current revision', async () => {
  const attempts = [];
  const post = async body => {
    attempts.push(body);
    if (attempts.length === 1) throw conflict;
    return { task: { ...updated, status: 'cancelled' } };
  };
  const result = await submitComputerDecision(target, input, post, async () => ({ tasks: [updated] }));
  assert.deepEqual(attempts, [input, { ...input, revision: 4 }]);
  assert.equal(result.task.status, 'cancelled');
});

test('a second conflict is surfaced; a grant or missing response is never retried', async () => {
  for (const [text, code, count] of [['撤销授权', 409, 2], ['授权1分钟', 409, 1], ['收回授权', 503, 1]]) {
    let posts = 0, reads = 0;
    const error = Object.assign(new Error('failed'), { status: code });
    await assert.rejects(submitComputerDecision(target, { ...input, text },
      async () => { posts++; throw error; },
      async () => { reads++; return { tasks: [updated] }; }), error);
    assert.equal(posts, count);
    assert.equal(reads, count - 1);
  }
});

test('no automatic revoke after a changed, missing, expired or unconfirmed assignment', async () => {
  const auth = updated.authorization;
  for (const patch of [
    { id: 'other' }, { deviceId: 'another' }, { projectId: 'different' }, { revision: 3 },
    { authorization: null }, { authorization: { ...auth, revoked: true } },
    { authorization: { ...auth, expired: true } }, { authorization: { ...auth, active: false } },
    { authorization: { ...auth, backgroundPlanId: 'other-plan' } },
    { authorization: { ...auth, grantId: 'other-grant' } },
  ]) {
    let posts = 0;
    await assert.rejects(submitComputerDecision(target, input, async () => { posts++; throw conflict; },
      async () => ({ tasks: [{ ...updated, ...patch }] })), conflict);
    assert.equal(posts, 1);
  }
});

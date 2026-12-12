import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createPersonalSchedules } from '../server/personal-schedules.mjs';

for (const action of ['rename', 'pause', 'reschedule', 'archive']) {
  test('a slow dispatch does not hide a later ' + action + ' from the same tick', async t => {
    const db = new DatabaseSync(':memory:');
    let at = Date.parse('2030-01-02T00:00:00.000Z');
    const calls = [];
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const service = createPersonalSchedules(db, {
      now: () => at, start: false, ledger: { get: () => null },
      dispatchPi: async (_owner, input) => {
        calls.push(input.title);
        if (calls.length === 1) {
          started.resolve();
          await release.promise;
        }
        return { status: 'succeeded' };
      },
    });
    t.after(async () => {
      release.resolve();
      await service.close();
      db.close();
    });
    const make = (name, time) => service.create('fixture', {
      id: randomUUID(), name, enabled: true, prompt: '模拟整理', template: 'custom',
      cadence: 'daily', time, timezone: 'Asia/Shanghai',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
    });
    make('第一项', '08:01');
    const item = make('第二项', '08:02');
    make('最后一项', '08:03');
    at += 4 * 60_000;
    const processing = service.tick();
    await started.promise;
    if (action === 'archive') await service.archive('fixture', item.id, { revision: 1 });
    else await service.update('fixture', item.id, {
      revision: 1, ...({ rename: { name: '已改名' }, pause: { enabled: false }, reschedule: { time: '10:00' } }[action]),
    });
    release.resolve();
    await processing;
    const snapshot = service.snapshot('fixture');
    assert.deepEqual(calls, action === 'rename' ? ['第一项', '已改名', '最后一项'] : ['第一项', '最后一项']);
    assert.equal(snapshot.runs.filter(r => r.planId === item.id).length, action === 'rename' ? 1 : 0);
    if (action === 'reschedule' || action === 'pause') {
      if (action === 'pause') await service.update('fixture', item.id, { enabled: true, time: '10:00', revision: 2 });
      at = Date.parse('2030-01-02T02:00:00.000Z');
      await service.tick();
      assert.deepEqual(calls, ['第一项', '最后一项', '第二项']);
      assert.equal(service.snapshot('fixture').runs[0].scheduledAt, new Date(at).toISOString());
    }
    await service.tick();
    assert.equal(calls.length, action === 'archive' ? 2 : 3);
  });
}

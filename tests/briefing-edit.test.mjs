import test from 'node:test';
import assert from 'node:assert/strict';
import { rebasePlan, samePlan } from '../web/src/briefing-edit.ts';
const base = {
  cadence: 'daily',
  time: '09:00',
  weekday: 2,
  enabled: false,
  timezone: 'Asia/Shanghai',
  revision: 3,
};

test('简报合并只覆盖本机主动编辑的字段，保留远端时间区和启用状态', () => {
  const local = { ...base, time: '10:00' };
  const remote = {
    ...base,
    revision: 4,
    enabled: true,
    time: '11:00',
    timezone: 'UTC',
    cadence: 'weekly',
    weekday: 5,
  };
  assert.deepEqual(rebasePlan(base, local, remote), { ...remote, time: '10:00' });
  assert.equal(local.revision, 3);
  assert.equal(remote.time, '11:00');
});

test('合并时保留明确的暂停、星期与时区操作，不携带旧修订号', () => {
  const original = { ...base, enabled: true };
  const local = { ...base, cadence: 'weekly', weekday: 6, timezone: 'UTC' };
  const remote = { ...original, time: '07:00', revision: 7 };
  const merged = rebasePlan(original, local, remote);
  assert.deepEqual(merged, { ...local, time: '07:00', revision: 7 });
  assert.equal(samePlan(merged, { ...merged, revision: 9 }), true);
  for (const key of ['time', 'cadence', 'weekday', 'timezone', 'enabled']) {
    assert.equal(samePlan(merged, { ...merged, [key]: original[key] }), false, key);
  }
});

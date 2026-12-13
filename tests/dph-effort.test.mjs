import assert from 'node:assert/strict';
import test from 'node:test';
import { dphEffort } from '../web/src/dph-effort.ts';

const low = { id: 'low', name: 'Low' },
  high = { id: 'high', name: 'High' };
const host = (efforts, reasoningEffort, defaultEffort) => ({
  model: { provider: 'alpha', model: 'chat', reasoningEffort },
  models: {
    groups: [
      {
        id: 'other',
        models: [{ id: 'chat', reasoning: { efforts: [{ id: 'old', name: 'Old' }] } }],
      },
      { id: 'alpha', models: [{ id: 'chat', reasoning: { efforts, defaultEffort } }] },
    ],
  },
});
test('缺少思考能力时允许直接对话，不虚构默认选项', () => {
  for (const value of [
    null,
    {},
    host([], undefined),
    { model: { reasoningEffort: 'low' }, models: null },
  ]) {
    assert.deepEqual(dphEffort(value).options, []);
    assert.equal(dphEffort(value).problem, '');
  }
  assert.equal(dphEffort(host([high, low])).label, '跟随主机');
  assert.equal(dphEffort(host([high, low], undefined, 'low')).current.id, 'low');
});
test('思考档位按主机和模型识别，原档位消失不回退，相同名称显示唯一编号', () => {
  const stale = dphEffort(host([low, high], 'old', 'high'));
  assert.match(stale.problem, /失效/);
  assert.equal(stale.current, undefined);
  assert.match(dphEffort(host([], 'old')).problem, /失效/);
  const valid = dphEffort(host([high, { id: 'custom', name: '深入' }], 'custom'));
  assert.equal(valid.current.label, '深入 · custom');
  assert.equal(valid.options[0].label, '深入 · high');
  const bad = dphEffort(host([low, low], 'low'));
  assert.match(bad.problem, /重复/);
  assert.deepEqual(bad.options, []);
});

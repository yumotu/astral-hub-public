import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planIntent } from '../web/src/pa-plan-intent.ts';
test('Only explicit scheduling starts a plan; looking at the calendar or declining does not', () => {
  for (const text of [
    '今天下午只有40分钟，帮我安排',
    '帮我规划明天的任务',
    'plan my next 20 minutes',
    '今晚半小时做什么',
  ])
    assert.equal(planIntent(text, false)?.kind, 'plan', text);
  for (const text of [
    '今天有哪些安排',
    '梳理今天的安排',
    '看看邮件',
    '今天还有40分钟',
    '不要帮我安排今天',
    '取消明天的日程',
    '今天能读完吗',
  ])
    assert.equal(planIntent(text, false), undefined, text);
  assert.equal(planIntent('只排一件事', false, true)?.kind, 'plan');
});
test('A plain time adjustment is scoped to an active plan and cannot silently change the date', () => {
  for (const [text, budget] of [
    ['改成20分钟', 20],
    ['只剩半小时', 30],
    ['调整为１小时', 60],
    ['make it 30 minutes', 30],
  ])
    assert.deepEqual(planIntent(text, true), { kind: 'adjust', budget });
  assert.equal(planIntent('改成20分钟', false), undefined);
  assert.equal(planIntent('改到明天下午20分钟', true), undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executionStatusLabel,
  executionToolLabel,
  executionUsageLabel,
  taskReportBody,
} from '../shared/superagent-presentation.mjs';
test('execution summaries use Chinese labels and do not expose unknown internal identifiers', () => {
  for (const name of ['succeeded', 'completed', 'done'])
    assert.equal(executionStatusLabel(name), '已完成');
  assert.equal(executionToolLabel('personal_workspace'), '查阅工作区资料');
  assert.equal(executionToolLabel('internal_unknown'), '资料处理');
  assert.equal(executionStatusLabel('internal_unknown'), '状态待核对');
  assert.equal(
    executionUsageLabel({ turns: 1, inputTokens: 910, outputTokens: 140 }),
    '1 轮 · 输入 910 / 输出 140 tokens',
  );
  assert.equal(executionUsageLabel({ turns: 1 }), '1 轮');
  assert.equal(executionUsageLabel({ inputTokens: 12 }), '输入 12 / 输出 未报告 tokens');
  assert.equal(executionUsageLabel({ inputTokens: NaN, outputTokens: -1 }), '');
});
test('report presentation removes legacy standalone status lines and demo prefixes without rewriting real report contents', () => {
  assert.equal(taskReportBody('已完成\n演示数据：材料已整理。', { demo: true }), '材料已整理。');
  assert.equal(
    taskReportBody('已完成\n演示数据：用户提交的真实正文。'),
    '演示数据：用户提交的真实正文。',
  );
  assert.equal(taskReportBody('已完成会议材料核对。'), '已完成会议材料核对。');
});

test('user messages retain their own status-like first line', () => {
  assert.equal(
    taskReportBody('已完成\n请继续下一项。', { stripStatus: false }),
    '已完成\n请继续下一项。',
  );
});

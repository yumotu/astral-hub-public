const statuses = Object.freeze({
  queued: '排队中',
  reserved: '已登记',
  dispatching: '正在安排',
  accepted: '已受理',
  running: '处理中',
  waiting_user: '待你确认',
  succeeded: '已完成',
  completed: '已完成',
  done: '已完成',
  failed: '处理失败',
  error: '处理失败',
  cancelled: '已停止',
  aborted: '已停止',
  unknown: '结果待核对',
  pending: '等待处理',
  streaming: '处理中',
});
export const executionStatusLabel = (status) => statuses[status] || '状态待核对';
const toolNames = Object.freeze({
  personal_workspace: '查阅工作区资料',
  web_search: '搜索公开资料',
  web_fetch: '阅读网页',
  app_functions: '查询日程与计划',
  ask_user: '向你确认',
});
export const executionToolLabel = (name) => toolNames[name] || '资料处理';
export function executionUsageLabel(usage = {}) {
  const count = (key) => (Number.isFinite(usage[key]) && usage[key] >= 0 ? usage[key] : null);
  const parts = [];
  if (count('turns') !== null) parts.push(`${count('turns')} 轮`);
  const input = count('inputTokens') ?? count('input'),
    output = count('outputTokens') ?? count('output');
  if (input !== null || output !== null)
    parts.push(`输入 ${input ?? '未报告'} / 输出 ${output ?? '未报告'} tokens`);
  if (count('cacheReadTokens') !== null) parts.push(`缓存命中 ${count('cacheReadTokens')} tokens`);
  return parts.join(' · ');
}
// A presentation-only compatibility cleanup for previous local demo/chat text.
// Task reports and execution state remain unchanged in persistent storage.
export function taskReportBody(text = '', { demo = false, stripStatus = true } = {}) {
  let value = stripStatus
    ? text.replace(
        /^(?:已完成|排队中|执行中|处理中|等待你的回复|待你确认|执行失败|处理失败|结果待核对|已停止)\s*\r?\n/,
        '',
      )
    : text;
  if (demo) value = value.replace(/^演示数据[：:]\s*/gm, '');
  return value;
}

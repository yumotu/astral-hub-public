const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  if (Object.hasOwn(digits, value)) return digits[value];
  const match = value.match(/^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/);
  return match ? (digits[match[1]] || 1) * 10 + (digits[match[2]] || 0) : NaN;
}

export function parseComputerAuthorization(text) {
  const value = text
    .normalize('NFKC')
    .trim()
    .replace(/[。！!，,\s]/g, '');
  if (['撤销授权', '取消授权', '收回授权'].includes(value)) return { action: 'revoke' };
  const match = value.match(/^(?:同意)?授权(?:有效期为|有效期|持续|为)?(.*)$/);
  if (!match) return null;
  const duration = match[1];
  if (['', '本次', '一次', '仅本次', '这一次'].includes(duration))
    return { action: 'grant', scope: 'once', minutes: null };
  if (['永久', '直到撤销', '长期'].includes(duration))
    return { action: 'grant', scope: 'persistent', minutes: null };
  if (duration === '半小时') return { action: 'grant', scope: 'timed', minutes: 30 };
  if (duration === '半天') return { action: 'grant', scope: 'timed', minutes: 720 };
  const parts = [
    ...duration.matchAll(/([0-9零一二两三四五六七八九十]+)(?:个)?(分钟|小时|天|周)(半?)/g),
  ];
  if (!parts.length || parts.map((part) => part[0]).join('') !== duration) return null;
  const units = { 分钟: 1, 小时: 60, 天: 1440, 周: 10080 };
  const minutes = parts.reduce(
    (sum, [, count, unit, half]) => sum + (number(count) + (half ? 0.5 : 0)) * units[unit],
    0,
  );
  return Number.isSafeInteger(minutes) && minutes > 0 && minutes <= 52_560_000
    ? { action: 'grant', scope: 'timed', minutes }
    : null;
}

export const looksLikeComputerAuthorization = (text) =>
  parseComputerAuthorization(text) !== null;

export function computerAuthorizationActive(task, at = Date.now()) {
  const grant = task.authorization;
  return !!(grant?.grantId && grant.active && !grant.revoked && !grant.expired &&
    (!grant.expiresAt || Date.parse(grant.expiresAt) > at));
}

export function resolveComputerAuthorization(text, tasks, at = Date.now()) {
  const decision = parseComputerAuthorization(text);
  if (!decision) return null;
  const seen = new Set();
  const candidates = tasks.filter(task => {
    if (decision.action === 'grant') return !!task.authorizationRequest;
    if (!computerAuthorizationActive(task, at) || seen.has(task.authorization.grantId)) return false;
    seen.add(task.authorization.grantId);
    return true;
  });
  return candidates.length ? { decision, candidates } : null;
}

// Explicit mode is authoritative. Automatic detection ignores negated clauses and
// commands mentioned as log subjects. It never grants permissions by itself.
export function computerAccess(text, mode = 'auto') {
  const clauses = text.normalize('NFKC').split(/[，,。；;\n]|但(?:是)?|然后|随后/);
  const positive = clauses.filter(clause => !/(?:不要|别|禁止|无需|不用|不必|不允许|不能|不执行|不修改|不删除)/.test(clause));
  const actions = positive.filter(clause => !/^\s*(?:只|仅)?(?:读取|查看|检查|分析|搜索|检索).*(?:日志|记录|输出|结果|状态)/.test(clause));
  const execute = mode === 'execute' || mode === 'auto' && actions.some(clause => /运行|执行|安装|构建|编译|\b(?:npm|pnpm|python|bash|shell)\b/i.test(clause));
  const edit = execute || mode === 'edit' || mode === 'auto' && actions.some(clause => /修改|编辑|写入|创建|新建|保存|移动|重命名|删除|整理|导出/.test(clause));
  return { access: edit ? 'edit' : 'read', execute,
    reason: mode !== 'auto' ? `你选择了${execute ? '文件与命令' : edit ? '修改文件' : '只读文件'}模式。` :
      execute ? '任务包含运行或执行命令的要求，命令可能修改项目文件。' :
      edit ? '任务包含修改或生成项目文件的要求。' : '任务仅检查或读取信息，无需文件修改与命令执行权限。' };
}

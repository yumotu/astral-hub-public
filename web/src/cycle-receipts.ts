// One unresolved manual request per account/plan in this tab. Never persist the
// prompt, token or output. Looking up a receipt must never start another task.
export function manualRequests(server: string, userId: string) {
  const pending = new Map<string, string>();
  const key = (planId: string) => 'astral.cycle.pending:' + JSON.stringify([server, userId, planId]);
  function read(planId: string) {
    if (pending.has(planId) || !userId) return pending.get(planId);
    try {
      const id = sessionStorage.getItem(key(planId));
      if (id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return id;
    } catch { /* A storage-restricted webview can still retry in memory. */ }
  }
  return {
    read,
    begin(planId: string) {
      const id = read(planId) ?? crypto.randomUUID();
      pending.set(planId, id);
      try {
        if (userId) sessionStorage.setItem(key(planId), id);
      } catch { /* Keep the same ID until this panel unmounts. */ }
      return id;
    },
    finish(planId: string, id: string) {
      if (pending.get(planId) === id) pending.delete(planId);
      try {
        if (userId && sessionStorage.getItem(key(planId)) === id) sessionStorage.removeItem(key(planId));
      } catch { /* A retained ID will still replay the same request. */ }
    },
  };
}

const messages: Record<string, string> = {
  reserved: '本次运行已登记，等待投递。',
  dispatching: '本次运行正在投递。',
  queued: '本次运行已排队。',
  running: '本次运行正在执行。',
  waiting_user: '本次运行需要你确认，请查看报告。',
  succeeded: '本次运行已完成，请查看报告。',
  failed: '本次运行失败，请查看报告。',
  cancelled: '本次运行已停止。',
  unknown: '本次运行结果待核对，请先查看原报告。',
};

type Receipt = { id?: string; planId?: string; slot?: string; status?: string; merged?: boolean };
export function manualFeedback(run: Receipt | undefined, planId: string, requestId: string) {
  if (run?.merged === true && !run.id && !run.status)
    return { message: '请求已合并，计划仅保留最近一期。', resolved: true };
  if (!run?.id || run.planId !== planId || run.slot !== 'manual:' + requestId ||
      !run.status || !Object.hasOwn(messages, run.status)) {
    throw new Error('运行回执不匹配，请先核对原报告。');
  }
  return { message: messages[run.status], resolved: run.status !== 'unknown' };
}

// Acknowledgement is separate from task execution. Only fresh user submissions auto-send.
// The id is also visible in history and long-poll responses. A different
// question, thinking mode or ordered attachment list is not a receipt.
export function samePaSubmission(payload, task) {
  return (
    task?.backend === 'pa' &&
    task.id === payload.id &&
    task.conversationId === payload.conversationId &&
    task.input === payload.input &&
    task.thinkingLevel === payload.thinkingLevel &&
    Array.isArray(task.attachments) &&
    Array.isArray(payload.attachments) &&
    task.attachments.length === payload.attachments.length &&
    task.attachments.every((id, index) => id === payload.attachments[index])
  );
}
function deliveryReceipt(payload, receipt, personal) {
  const task = receipt?.task;
  if (
    task?.id === payload.id &&
    task?.conversationId === payload.conversationId &&
    ((!personal && task.backend !== 'pa') || samePaSubmission(payload, task)) &&
    (task.deviceId ?? null) === (payload.deviceId ?? null) &&
    (!payload.projectId || task.projectId === payload.projectId) &&
    typeof task.status === 'string' &&
    task.status.trim()
  )
    return { status: 'accepted', error: '', receipt };
  // Never put content from a mismatched receipt into the rendered task list.
  return {
    status: 'unknown',
    receipt: undefined,
    error: '送达回执与当前消息不匹配，请核对原编号。',
  };
}

/** @param {{initial?:any[],send:(payload:any,signal:AbortSignal)=>Promise<any>,lookup:(id:string)=>Promise<any>,persist?:(rows:any[])=>void,maxConcurrent?:number,personal?:boolean}} options */
export function createMessageOutbox({
  initial = [],
  personal = false,
  send,
  lookup,
  persist = () => {},
  maxConcurrent = 4,
}) {
  let closed = false,
    rows = initial
      .filter((r) => r?.payload?.id && r?.payload?.conversationId)
      .map((r) => {
        if (r.status === 'accepted') return { ...r, ...deliveryReceipt(r.payload, r.receipt, personal) };
        // "sending" must be persisted before any network call. Only a fresh
        // queue entry with an explicit marker is safe to recover as a draft.
        // Older entries lacked the marker even when retrying an earlier send.
        const held = r.status === 'held' || (r.status === 'queued' && r.retrying === false);
        return {
          ...r,
          receipt: undefined,
          status: held ? 'held' : 'unknown',
          error: held ? '' : '页面曾断开，请查询送达状态或使用原编号重试。',
        };
      });
  const listeners = new Set(),
    active = new Map(),
    controllers = new Map();
  const publish = (next, { required = false } = {}) => {
    try {
      persist(next);
    } catch (e) {
      if (required) throw Error('无法保存待发送内容，请先释放浏览器存储空间。');
    }
    rows = next;
    for (const fn of listeners) fn();
  };
  const update = (id, patch) =>
    publish(rows.map((r) => (r.payload.id === id ? { ...r, ...patch } : r)));
  const unsubmitted = (row) => ['queued', 'held'].includes(row?.status) && !row.retrying;
  // Stop dispatch synchronously, before navigating, validating an existing
  // draft or reading history. A failed handoff must not restart delivery.
  function holdForDraft(row, conversationId) {
    if (
      closed ||
      !rows.includes(row) ||
      row.payload.conversationId !== conversationId ||
      (!unsubmitted(row) && row.status !== 'rejected')
    )
      throw Error('投递状态已变化，请核对后再操作。');
    if (row.status !== 'queued') return row;
    const held = { ...row, status: 'held' };
    publish(rows.map((item) => (item === row ? held : item)));
    return held;
  }
  function pump() {
    if (closed) return;
    for (const row of rows) {
      if (active.size >= maxConcurrent) break;
      if (row.status !== 'queued' || active.has(row.payload.conversationId)) continue;
      const previous = rows
        .slice(0, rows.indexOf(row))
        .some(
          (r) =>
            r.payload.conversationId === row.payload.conversationId &&
            ['queued', 'sending', 'unknown'].includes(r.status),
        );
      if (previous) continue;
      const id = row.payload.id,
        conversation = row.payload.conversationId;
      try {
        publish(
          rows.map((r) => (r.payload.id === id ? { ...r, status: 'sending', error: '' } : r)),
          { required: true },
        );
      } catch (e) {
        update(id, { status: 'unknown', error: e.message });
        continue;
      }
      active.set(conversation, id);
      const controller = new AbortController();
      controllers.set(id, controller);
      Promise.resolve()
        .then(() => send(row.payload, controller.signal))
        .then(
          (result) => {
            if (!closed && active.get(conversation) === id)
              update(id, deliveryReceipt(row.payload, result, personal));
          },
          (e) => {
            if (!closed && active.get(conversation) === id)
              update(id, {
                status: e.status >= 400 && e.status < 500 ? 'rejected' : 'unknown',
                error: e.message || '未确认送达，请查询后使用原编号重试。',
              });
          },
        )
        .finally(() => {
          if (active.get(conversation) === id) active.delete(conversation);
          controllers.delete(id);
          pump();
        });
    }
  }
  return {
    snapshot: () => rows,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    add(payload, files = []) {
      if (closed) throw Error('账号已切换，请重新打开对话。');
      if (rows.some((r) => r.payload.id === payload.id)) throw Error('这个请求已在待发送列表中。');
      const next = [
        ...rows,
        {
          payload: structuredClone(payload),
          files: structuredClone(files),
          status: 'queued',
          retrying: false,
          error: '',
          createdAt: new Date().toISOString(),
        },
      ];
      if (next.length > 500 || JSON.stringify(next).length > 1000000)
        throw Error('本机待确认消息较多，请先处理发送列表。');
      publish(next, { required: true });
      queueMicrotask(pump);
    },
    retry(id) {
      const r = rows.find((r) => r.payload.id === id);
      if (!r || !['unknown', 'rejected'].includes(r.status)) return;
      // A retried request can already exist on the server even if it is now
      // waiting for a free slot. Never convert it into a fresh editable send.
      // The payload object identifies this attempt in memory. A retry keeps
      // the wire ID and data, but must not inherit its predecessor's lookups.
      update(id, { payload: { ...r.payload }, status: 'queued', error: '', retrying: true });
      pump();
    },
    async reconcile(id) {
      const pending = (row) =>
        row.payload.id === id && ['unknown', 'rejected'].includes(row.status);
      const r = rows.find(pending);
      if (!r || closed) return;
      // A concurrent 404 or network error replaces the row but leaves its
      // attempt pending. Once accepted or removed, no later result applies.
      const stillPending = () =>
        !closed && rows.some((row) => row.payload === r.payload && pending(row));
      try {
        const receipt = await lookup(id);
        if (!stillPending()) return;
        if (receipt) {
          update(id, deliveryReceipt(r.payload, receipt, personal));
          pump();
        } else
          update(id, {
            error: '服务器暂无此请求的确认。可继续查询，或用原编号重试；不会自动生成新编号。',
          });
      } catch (e) {
        if (stillPending()) update(id, { error: e.message });
      }
    },
    edit(id, input) {
      const r = rows.find((r) => r.payload.id === id);
      if (!unsubmitted(r)) throw Error('只有尚未投递的消息可以修改。');
      publish(
        rows.map((r) => (r.payload.id === id ? { ...r, payload: { ...r.payload, input } } : r)),
        { required: true },
      );
    },
    remove(id) {
      const r = rows.find((r) => r.payload.id === id);
      if (r && !unsubmitted(r) && r.status !== 'rejected')
        throw Error('这条消息可能已送达，请先核对。');
      if (r)
        publish(
          rows.filter((row) => row !== r),
          { required: true },
        );
    },
    holdForDraft,
    takeDraft(row, conversationId, text, staged, uploading = false) {
      row = holdForDraft(row, conversationId);
      if (uploading) throw Error('请等待附件上传完成再取回。');
      const input = [row.payload.input, text].filter(Boolean).join('\n\n');
      if (input.length > 8000)
        throw Error('合并后超过 8000 字，已保留原消息和当前草稿。请先缩短草稿。');
      const files = new Map([...(row.files || []), ...staged].map((file) => [file.id, file]));
      if (row.payload.attachments?.some((id) => !files.has(id)))
        throw Error('部分附件暂时无法恢复，已保留原消息。');
      if (files.size > 8) throw Error('合计超过 8 个附件，已保留原消息和当前草稿。请先减少附件。');
      publish(
        rows.filter((item) => item !== row),
        { required: true },
      );
      return { input, files: [...files.values()] };
    },
    confirm(ids) {
      const accepted = new Set(ids);
      const next = rows.filter((r) => !accepted.has(r.payload.id));
      for (const [conversation, id] of active) if (accepted.has(id)) active.delete(conversation);
      if (next.length !== rows.length) publish(next);
      pump();
    },
    close() {
      closed = true;
      for (const c of controllers.values()) c.abort();
      publish([]);
      listeners.clear();
    },
  };
}

import { z } from 'zod';
import { projectCaptureCursor, projectProgressId } from './project-progress.mjs';

export const captureProjectPath = '/assistant/project-progress';
export const captureAgendaPath = '/superagent/agenda';
export const captureTitleLimit = 160;
export const captureTextLimit = 8000;
export const captureProjectTextLimit = 4000;
export const captureAgendaNotesLimit = 2000;

const identifier = z.string().min(1);
const titleField = z.string().trim().min(1).max(captureTitleLimit);
const projectInput = z.object({ projectId: identifier, title: titleField });
const agendaInput = z.object({
  title: titleField,
  date: z.iso.date().refine((value) => value >= '0001-01-01'),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});
const operationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), ...projectInput.shape }),
  z.object({ kind: z.literal('agenda'), ...agendaInput.shape }),
]);
const entrySchema = z.object({
  id: z.uuid(),
  source: z.enum(['share', 'selection', 'link']),
  // Optional so older journals and clients can read these entries as plain shares.
  piReply: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  replySource: z.literal('pa').optional(),
  text: z
    .string()
    .min(1)
    .max(captureTextLimit)
    .refine((value) => !!value.trim()),
  truncated: z.boolean(),
});
const itemSchema = entrySchema
  .extend({
    savedAt: z.iso.datetime(),
    operation: operationSchema.optional(),
    rejected: z.object({ key: z.uuid(), title: titleField }).optional(),
    receipt: identifier.optional(),
    archived: z.literal(true).optional(),
  })
  .refine(({ receipt, operation, archived, id }) =>
    (!receipt || !!operation) && (!archived || (operation?.kind === 'agenda' && receipt === id)));
const journalSchema = z.object({ items: z.array(itemSchema), dismissed: z.array(z.uuid()) });

/** @typedef {z.infer<typeof entrySchema>} CaptureEntry */
/** @typedef {z.infer<typeof itemSchema>} CaptureItem */
/** @typedef {z.infer<typeof operationSchema>} CaptureOperation */
/** @typedef {{kind: 'agenda', id: string} | {kind: 'project', projectId: string, captureId: string, id: string}} CaptureDestination */

/**
 * Reopen a confirmed result without rebuilding or replaying its write request.
 * @param {CaptureItem} item
 * @returns {CaptureDestination | null}
 */
export function captureDestination({ id, archived, operation, receipt }) {
  if (!receipt || !operation || archived) return null;
  if (operation.kind === 'agenda') return receipt === id ? { kind: 'agenda', id } : null;
  const record = projectCaptureCursor.safeParse(receipt);
  if (!record.success || !projectProgressId.safeParse(operation.projectId).success) return null;
  return { kind: 'project', projectId: operation.projectId, captureId: id, id: record.data };
}

/** Remembers delivery identifiers across WebView restarts without recording their text or account. */
export function createCaptureDeliveries(storage = () => globalThis.localStorage) {
  const key = 'astral.capture-deliveries';
  const schema = z.array(z.uuid()).max(1024);
  const received = new Set();
  return {
    accept(id) {
      if (received.has(id)) return false;
      received.add(id);
      try {
        const target = storage();
        const ids = schema.parse(JSON.parse(target.getItem(key) ?? '[]'));
        if (ids.includes(id)) return false;
        target.setItem(key, JSON.stringify([...ids, id].slice(-1024)));
      } catch {
        // An unavailable browser store still deduplicates within this session.
      }
      return true;
    },
  };
}

/** @param {unknown} id @param {CaptureEntry['source']} source @param {string} text @param {boolean} truncated */
export function captureDelivery(id, source, text, truncated) {
  const parsed = z.uuid().safeParse(id);
  const last = text.charCodeAt(captureTextLimit - 1);
  const result = entrySchema.safeParse({
    id: parsed.success ? parsed.data : crypto.randomUUID(),
    source,
    text: text.length > captureTextLimit
      ? text.slice(0, captureTextLimit - Number(last >= 0xd800 && last <= 0xdbff)) : text,
    truncated: truncated || text.length > captureTextLimit,
  });
  return result.success ? result.data : null;
}

/** @param {string} conversation @param {string} turn @param {string} text @param {'pa'|'pi'} [source] */
export async function piReplyCapture(conversation, turn, text, source = 'pi') {
  // Preserve receipts created before native PA conversations existed.
  const identity = source === 'pa' ? ['pa', conversation, turn] : [conversation, turn];
  const bytes = new TextEncoder().encode(JSON.stringify(identity));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const piReply = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return entrySchema.parse({
    id: crypto.randomUUID(), source: 'share', piReply, text, truncated: false,
    ...(source === 'pa' && { replySource: 'pa' }),
  });
}

/** @param {CaptureItem} item */
export function captureRequest(item) {
  const operation = item.operation;
  if (!operation) throw new Error('请先确认整理去向。');
  if (operation.kind === 'project') {
    return {
      path: captureProjectPath + '/captures',
      body: {
        projectId: operation.projectId,
        captureId: item.id,
        title: operation.title,
        text: item.text,
      },
    };
  }
  return {
    path: captureAgendaPath,
    body: {
      id: item.id,
      kind: 'event',
      title: operation.title,
      date: operation.date,
      time: operation.time,
      notes: item.text,
    },
  };
}

/** @param {CaptureItem} item @param {unknown} result */
export function captureReceipt(item, result) {
  const operation = item.operation;
  const parsed = z.object({ item: z.object({ id: identifier }).passthrough() }).safeParse(result);
  const row = parsed.success ? parsed.data.item : null;
  if (row && row.id.trim() && operation) {
    // An agenda item may already have been edited on another device.
    if (operation.kind === 'agenda' && row.id === item.id) return row.id;
    if (operation.kind === 'project' && row.captureId === item.id &&
        row.projectId === operation.projectId && row.title === operation.title &&
        row.text === item.text) return row.id;
  }
  throw new Error('服务器回执与原请求不匹配，请核对后重试原请求。');
}

/** @param {Storage} storage @param {string} server @param {string} owner */
export function createCaptureInbox(storage, server, owner) {
  if (!server || !owner) throw new Error('登录后才能保存到待整理。');
  const key = 'astral.capture-inbox:' + JSON.stringify([server, owner]);
  function snapshot() {
    const raw = storage.getItem(key);
    if (raw === null) return { items: [], dismissed: [] };
    const result = journalSchema.safeParse(JSON.parse(raw));
    if (!result.success) throw new Error('本机待整理记录无法读取。');
    return result.data;
  }
  async function change(apply) {
    const update = () => {
      const store = snapshot();
      const result = apply(store);
      storage.setItem(key, JSON.stringify(store));
      return result;
    };
    // The lock protects both destination selection and local updates across WebViews/tabs.
    return globalThis.navigator?.locks
      ? navigator.locks.request(key, async () => update())
      : update();
  }
  return {
    key,
    read: () => snapshot().items,
    has(id) {
      const { items, dismissed } = snapshot();
      return dismissed.includes(id) || items.some((item) => item.id === id);
    },
    /** @param {CaptureEntry} incoming */
    save(incoming) {
      const entry = entrySchema.parse(incoming);
      return change(({ items, dismissed }) => {
        const existing = items.find((item) => item.id === entry.id ||
          (entry.piReply && item.piReply === entry.piReply && item.text === entry.text));
        if (existing) return existing;
        if (dismissed.includes(entry.id)) return null;
        const item = { ...entry, savedAt: new Date().toISOString() };
        items.unshift(item);
        return item;
      });
    },
    // Separate from the journal lock so editing other entries never waits for the network.
    /** @param {string} id @param {AbortSignal} signal @param {() => Promise<void>} run */
    deliver(id, signal, run) {
      return globalThis.navigator?.locks
        ? navigator.locks.request(key + ':delivery:' + id, { signal }, run)
        : run();
    },
    /** @param {string} id @param {CaptureOperation} input @param {CaptureItem} [expected] */
    async prepare(id, input, expected) {
      const parsed = operationSchema.safeParse(input);
      if (!parsed.success) throw new Error('请填写有效的标题和整理去向。');
      const operation = parsed.data;
      return change(({ items }) => {
        const item = items.find((value) => value.id === id);
        if (!item) throw new Error('这条待整理内容已移除。');
        if (expected && (expected.id !== id || item.rejected?.key !== expected.rejected?.key))
          throw new Error('这条内容的整理状态已变化，请重新选择去向。');
        if (item.operation) {
          if (JSON.stringify(item.operation) !== JSON.stringify(operation))
            throw new Error('这条内容已有提交记录，请重试原请求。');
          return item;
        }
        // The connection can disappear while waiting for a Web Lock.
        if (globalThis.navigator?.onLine === false) throw new Error('尚未提交，联网后可继续编辑并确认。');
        if (item.truncated) throw new Error('原文未完整带入，请分段重新分享。');
        if (operation.kind === 'project' && item.text.length > captureProjectTextLimit)
          throw new Error('项目条目最多 4000 字符，请分段后重新分享。');
        if (operation.kind === 'agenda' && item.text.length > captureAgendaNotesLimit)
          throw new Error('日程备注最多 2000 字符，请分段后重新分享。');
        item.operation = operation;
        return item;
      });
    },
    /** @param {CaptureItem} prepared @param {unknown} cause */
    async recoverProject(prepared, cause) {
      if (prepared.operation?.kind !== 'project' || prepared.receipt ||
          cause?.status !== 404 || cause.code !== 'PROJECT_CAPTURE_NOT_WRITTEN') return false;
      return change(({ items }) => {
        const item = items.find(value => value.id === prepared.id);
        if (item?.operation?.kind !== 'project' || item.receipt ||
            item.rejected?.key !== prepared.rejected?.key ||
            JSON.stringify(item.operation) !== JSON.stringify(prepared.operation)) return false;
        item.rejected = { key: crypto.randomUUID(), title: item.operation.title };
        delete item.operation;
        return true;
      });
    },
    /** @param {string} id @param {string} receipt @param {boolean} [archived] @param {CaptureItem} [expected] */
    complete(id, receipt, archived = false, expected) {
      const validReceipt = identifier.parse(receipt);
      return change(({ items }) => {
        const item = items.find((value) => value.id === id);
        if (!item?.operation) return;
        if (expected && (expected.id !== id || item.rejected?.key !== expected.rejected?.key ||
            JSON.stringify(expected.operation) !== JSON.stringify(item.operation)))
          throw new Error('整理去向已变化，请核对服务器结果。');
        if ((item.receipt && item.receipt !== validReceipt) ||
            (item.operation.kind === 'agenda' && validReceipt !== id) ||
            (archived && item.operation.kind !== 'agenda'))
          throw new Error('回执与本机记录不一致，请核对服务器结果。');
        item.receipt = validReceipt;
        delete item.rejected;
        if (archived) item.archived = true;
      });
    },
    /** @param {string} id */
    dismiss(id) {
      return change(({ items, dismissed }) => {
        const index = items.findIndex((value) => value.id === id);
        if (index < 0) return;
        if (items[index].operation && !items[index].receipt) throw new Error('请先核对提交结果。');
        items.splice(index, 1);
        dismissed.push(id);
      });
    },
  };
}

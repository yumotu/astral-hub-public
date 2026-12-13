import type { OutboxRow } from './message-outbox';
import type { PiTask } from './pi-tasks';

// Never construct the sending manager for retired conversations. This snapshot
// belongs to the selected legacy room and is never written back to the outbox.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const validArchiveFile = (file: OutboxRow['files'][number]) =>
  file &&
  (file.source == null || String(file.source) === 'server') &&
  typeof file.id === 'string' &&
  uuid.test(file.id) &&
  typeof file.name === 'string' &&
  Number.isSafeInteger(file.bytes) &&
  file.bytes >= 0;

type ArchiveTarget = { deviceId: string; projectId: string };
export type ArchiveRecord = {
  id: string;
  conversationId: string;
  deviceId?: string | null;
  projectId?: string | null;
  status: string;
  input: string;
  attachments?: Array<string | { id: string }>;
};

// Relay returns file descriptors, while server history returns their ids.
// Neither a request id nor a matching display name proves delivery by itself.
export function matchesArchiveRecord(row: OutboxRow, record?: ArchiveRecord) {
  const p = row.payload;
  if (
    !record ||
    record.id !== p.id ||
    record.conversationId !== p.conversationId ||
    record.input !== p.input ||
    (record.deviceId ?? null) !== (p.deviceId ?? null) ||
    (record.projectId ?? null) !== (p.projectId ?? null) ||
    typeof record.status !== 'string' ||
    !record.status.trim()
  )
    return false;
  const files = record.attachments ?? [];
  return (
    Array.isArray(files) &&
    files.length === p.attachments.length &&
    files.every((file, i) => (typeof file === 'string' ? file : file?.id) === p.attachments[i])
  );
}

export function archiveReceipt(row: OutboxRow, task?: PiTask): OutboxRow {
  const p = row.payload;
  if (
    !task ||
    !matchesArchiveRecord(row, task) ||
    typeof task.output !== 'string' ||
    !Array.isArray(task.attachments) ||
    task.attachments.some((id) => typeof id !== 'string') ||
    (task.attachmentFiles != null &&
      (!Array.isArray(task.attachmentFiles) ||
        !task.attachmentFiles.every(
          (file) => validArchiveFile(file) && p.attachments.includes(file.id),
        )))
  ) {
    return {
      ...row,
      status: 'unknown',
      receipt: undefined,
      error: '回执与旧消息不符，未确认送达。',
    };
  }
  return { ...row, status: 'accepted', receipt: { task }, error: '' };
}

export function archiveRows(
  storage: Pick<Storage, 'getItem'>,
  server: string,
  owner: string,
  room?: string,
  computer?: ArchiveTarget,
) {
  const rows: OutboxRow[] = [];
  if (!server || !owner || !room) return rows;
  try {
    const target = computer ? JSON.stringify([computer.deviceId, computer.projectId]) : 'server';
    const key = 'astral.outbox:' + JSON.stringify([server, owner, target]);
    const data = JSON.parse(storage.getItem(key) || '[]');
    if (!Array.isArray(data)) return rows;
    const seen = new Set<string>();
    for (const row of data as OutboxRow[]) {
      const original = row?.payload;
      if (!original || !Array.isArray(row.files)) continue;
      // Some early text-only snapshots omitted attachments. A missing retry
      // marker must never be interpreted as proof of a fresh queued message.
      const p =
        original.attachments === undefined && row.files.length === 0
          ? { ...original, attachments: [] }
          : original;
      if (
        p?.conversationId !== room ||
        (p.deviceId ?? null) !== (computer?.deviceId ?? null) ||
        (computer && p.projectId !== computer.projectId) ||
        typeof p.id !== 'string' ||
        !uuid.test(p.id) ||
        seen.has(p.id) ||
        typeof p.input !== 'string' ||
        !Array.isArray(p.attachments) ||
        !p.attachments.every((id) => typeof id === 'string' && uuid.test(id)) ||
        !row.files.every((file) => validArchiveFile(file) && p.attachments.includes(file.id)) ||
        !['held', 'queued', 'unknown', 'rejected', 'sending', 'accepted'].includes(row.status)
      )
        continue;
      seen.add(p.id);
      const held = row.status === 'held' || (row.status === 'queued' && row.retrying === false);
      rows.push(
        row.status === 'accepted'
          ? archiveReceipt({ ...row, payload: p }, row.receipt?.task)
          : {
              ...row,
              payload: p,
              status: held ? 'held' : row.status === 'rejected' ? 'rejected' : 'unknown',
              receipt: undefined,
              error: '',
            },
      );
    }
  } catch {
    /* A disabled or outdated session store must not block server history. */
  }
  return rows;
}

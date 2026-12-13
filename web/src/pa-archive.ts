import type { OutboxRow } from './message-outbox';
import type { PiTask } from './pi-tasks';

// Never construct the sending manager for retired conversations. This snapshot
// belongs to the selected legacy room and is never written back to the outbox.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validFile = (file: OutboxRow['files'][number]) =>
  file &&
  !file.source &&
  typeof file.id === 'string' &&
  uuid.test(file.id) &&
  typeof file.name === 'string' &&
  Number.isFinite(file.bytes) &&
  file.bytes >= 0;

export function archiveReceipt(row: OutboxRow, task?: PiTask): OutboxRow {
  const p = row.payload;
  if (
    !task ||
    task.id !== p.id ||
    task.conversationId !== p.conversationId ||
    task.input !== p.input ||
    (task.projectId ?? null) !== (p.projectId ?? null) ||
    typeof task.output !== 'string' ||
    typeof task.status !== 'string' ||
    !task.status.trim() ||
    !Array.isArray(task.attachments) ||
    task.attachments.length !== p.attachments.length ||
    task.attachments.some((id, i) => id !== p.attachments[i]) ||
    (task.attachmentFiles != null &&
      (!Array.isArray(task.attachmentFiles) ||
        !task.attachmentFiles.every((file) => validFile(file) && p.attachments.includes(file.id))))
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
) {
  const rows: OutboxRow[] = [];
  if (!server || !owner || !room) return rows;
  try {
    const key = 'astral.outbox:' + JSON.stringify([server, owner, 'server']);
    const data = JSON.parse(storage.getItem(key) || '[]');
    if (!Array.isArray(data)) return rows;
    const seen = new Set<string>();
    for (const row of data as OutboxRow[]) {
      const p = row?.payload;
      if (
        p?.conversationId !== room ||
        p.deviceId ||
        typeof p.id !== 'string' ||
        !uuid.test(p.id) ||
        seen.has(p.id) ||
        typeof p.input !== 'string' ||
        !Array.isArray(p.attachments) ||
        !p.attachments.every((id) => typeof id === 'string' && uuid.test(id)) ||
        !Array.isArray(row.files) ||
        !row.files.every((file) => validFile(file) && p.attachments.includes(file.id)) ||
        !['held', 'queued', 'unknown', 'rejected', 'sending', 'accepted'].includes(row.status)
      )
        continue;
      seen.add(p.id);
      const held = row.status === 'held' || (row.status === 'queued' && row.retrying === false);
      rows.push(
        row.status === 'accepted'
          ? archiveReceipt(row, row.receipt?.task)
          : {
              ...row,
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

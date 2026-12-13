import { api } from './data.ts';
import type { Settings } from './types';
import type { PiTask } from './pi-tasks';
import type { OutboxRow } from './message-outbox';

export type PaRoom = {
  backend: 'pa';
  id: string;
  title: string;
  count: number;
  createdAt: string;
  updatedAt: string;
};
export type PaTurn = PiTask & {
  backend: 'pa';
  seq: number;
  thinkingLevel: 'off' | 'high';
  sources?: string[];
};
type Submission = Pick<
  OutboxRow['payload'],
  'id' | 'conversationId' | 'input' | 'attachments' | 'thinkingLevel'
>;
const rooms = '/personal-agent/conversations';
const messages = '/personal-agent/messages';
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const statuses = new Set(['queued', 'running', 'cancelled', 'interrupted', 'error', 'done']);

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('星屿回执与当前对话不符，请核对原记录。');
}
function route(id: string) {
  check(uuid.test(id));
  return '/' + id;
}
function verifyRoom(room: PaRoom, expected?: string) {
  check(
    room?.backend === 'pa' &&
      uuid.test(room.id) &&
      (!expected || room.id === expected) &&
      typeof room.title === 'string' &&
      Number.isSafeInteger(room.count) &&
      room.count >= 0,
  );
  return room;
}
function verifyTask(task: PaTurn, id: string, conversationId?: string) {
  check(
    task?.backend === 'pa' &&
      uuid.test(task.id) &&
      task.id === id &&
      uuid.test(task.conversationId) &&
      (!conversationId || task.conversationId === conversationId) &&
      Number.isSafeInteger(task.seq) &&
      task.seq > 0 &&
      Number.isSafeInteger(task.revision) &&
      task.revision > 0 &&
      statuses.has(task.status) &&
      typeof task.input === 'string' &&
      typeof task.output === 'string' &&
      (task.status !== 'done' || task.output.trim()) &&
      Array.isArray(task.attachments) &&
      Array.isArray(task.attachmentFiles) &&
      task.attachments.length === task.attachmentFiles.length &&
      task.attachmentFiles.every(
        (f, i) => f?.source === 'pa' && uuid.test(f.id) && f.id === task.attachments[i],
      ),
  );
  return task;
}

export function mergePaTurns(
  current: readonly PaTurn[],
  incoming: readonly PaTurn[],
  conversationId: string,
) {
  const byId = new Map<string, PaTurn>(),
    bySeq = new Map<number, string>();
  for (const task of [...current, ...incoming]) {
    verifyTask(task, task.id, conversationId);
    const prior = byId.get(task.id);
    check(!prior || prior.seq === task.seq);
    check(!bySeq.has(task.seq) || bySeq.get(task.seq) === task.id);
    bySeq.set(task.seq, task.id);
    if (
      !prior ||
      (prior.revision <= task.revision && (prior.status === 'queued' || prior.status === 'running'))
    )
      byId.set(task.id, task);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export function personalChats(settings: Settings) {
  const request = <T>(path: string, signal?: AbortSignal, body?: unknown, method?: string) =>
    api<T>(settings, path, body, method, false, { signal, timeout: 30000, fresh: true });
  return {
    async list(signal?: AbortSignal) {
      const result = await request<{ conversations: PaRoom[]; configured: boolean }>(rooms, signal);
      check(Array.isArray(result?.conversations) && typeof result.configured === 'boolean');
      const ids = new Set<string>();
      for (const room of result.conversations) {
        verifyRoom(room);
        check(!ids.has(room.id));
        ids.add(room.id);
      }
      return result;
    },
    async create(id: string, signal?: AbortSignal) {
      const result = await request<{ conversation: PaRoom }>(rooms, signal, { id });
      return verifyRoom(result?.conversation, id);
    },
    async page(id: string, before?: number, signal?: AbortSignal) {
      const path = rooms + route(id) + (before === undefined ? '' : '?before=' + before);
      const result = await request<{ conversation: PaRoom; tasks: PaTurn[] }>(path, signal);
      const room = verifyRoom(result?.conversation, id);
      check(Array.isArray(result.tasks));
      const end = before === undefined ? room.count : before - 1;
      check(
        Number.isSafeInteger(end) &&
          end >= 0 &&
          end <= room.count &&
          result.tasks.length === Math.min(50, end),
      );
      const ids = new Set<string>();
      for (const [index, task] of result.tasks.entries()) {
        verifyTask(task, task?.id, id);
        check(!ids.has(task.id) && task.seq === end - result.tasks.length + index + 1);
        ids.add(task.id);
      }
      return { room, tasks: result.tasks, before: end > 50 ? end - 49 : null };
    },
    async send(
      { id, conversationId, input, attachments, thinkingLevel }: Submission,
      signal?: AbortSignal,
    ) {
      const result = await request<{ task: PaTurn }>(messages, signal, {
        id,
        conversationId,
        input,
        attachments,
        thinkingLevel,
      });
      const task = verifyTask(result?.task, id, conversationId);
      check(
        task.input === input &&
          task.thinkingLevel === thinkingLevel &&
          task.attachments.length === attachments.length &&
          task.attachments.every((v, i) => v === attachments[i]),
      );
      return { task };
    },
    async lookup(id: string, conversationId?: string, after?: number, signal?: AbortSignal) {
      const path = messages + route(id) + (after === undefined ? '' : '?after=' + after);
      const result = await request<{ task: PaTurn }>(path, signal);
      return { task: verifyTask(result?.task, id, conversationId) };
    },
    async stop(task: PaTurn, signal?: AbortSignal) {
      const result = await request<{ task: PaTurn }>(
        messages + route(task.id),
        signal,
        undefined,
        'DELETE',
      );
      const stopped = verifyTask(result?.task, task.id, task.conversationId);
      check(
        stopped.seq === task.seq && stopped.status !== 'queued' && stopped.status !== 'running',
      );
      return stopped;
    },
  };
}

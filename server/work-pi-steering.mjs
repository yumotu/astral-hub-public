import { setTimeout as wait } from 'node:timers/promises';
import { fail } from './accounts.mjs';

export async function deliverPiSteering(task, { parent, active, prepare, send }) {
  const live = parent();
  if (
    !active() ||
    live?.status !== 'running' ||
    live.conversationId !== task.conversationId ||
    live.access !== task.access
  )
    throw fail(409, '当前任务或执行权限已变化，请将补充作为下一条消息发送。');
  const payload = prepare();
  const deadline = Date.now() + 60000;
  while (parent()?.status === 'running') {
    try {
      await send(payload);
      return;
    } catch (error) {
      if (error.status !== 503 || Date.now() >= deadline || parent()?.status !== 'running')
        throw error;
      await wait(250);
    }
  }
  throw fail(409, '当前任务已经结束，请将补充作为下一条消息发送。');
}

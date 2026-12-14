import { z } from 'zod';
import { fail } from '../accounts.mjs';
import { uuid, projectIdSchema, messageSchema } from './schemas.mjs';

export async function superagentRoutes({ path, method, req, json, actor }, {
  options, superagent, runtimes, defaultPi, limit, body, piSubagents,
  projectFor, runtimeBindings, branches, chatFiles, subagentDispatcher,
}) {
  if (path === '/api/superagent/tasks' && method === 'GET') {
    const computer = options.superagentComputer?.();
    const computers = computer?.snapshot(actor.id);
    await options.superagentDph?.()?.refresh(actor.id);
    const snapshot = superagent.snapshot(actor.id);
    json(200, {
      ...snapshot,
      tasks: snapshot.tasks.map(task => ({ ...task, ...computer?.describe(actor.id, task.id), ...options.superagentDph?.()?.describe(actor.id,task.id) })),
      runtimes: [...new Set([...runtimes, ...(computers?.targets.length ? ['Remote'] : [])])],
      computers: computers?.targets ?? [],
      runtimeAvailability: { DPH: options.ownedDphAdapter ? options.superagentDph?.()?.status(actor.id) : {available:true,configured:true,guide:''} },
      attachmentRuntimes: defaultPi ? ['Pi'] : [],
    });
    return true;
  }
  if (path === '/api/superagent/tasks' && method === 'POST') {
    limit(`superagent-task:${actor.id}`, 30);
    const p = z.object({
      id: uuid,
      title: z.string().trim().min(1).max(200),
      input: z.string().trim().min(1).max(8000),
      runtime: z.enum(['Pi', 'DPH', 'Remote']).default('DPH'),
      conversationId: z.string().max(200).nullable().optional(),
      projectId: z.string().max(100).nullable().optional(),
      attachments: z.array(uuid).max(8).default([]),
    }).strict().parse(await body(req));
    const existingDelegation = superagent.get(actor.id,p.id);
    if(p.runtime==='DPH' && options.ownedDphAdapter && !existingDelegation) await options.superagentDph().admit(actor,p);
    const linkedPi = piSubagents.owns(actor.id, p.id);
    if (options.superagentComputer?.()?.owns(actor.id, p.id))
      throw fail(409, '此任务已绑定电脑执行器，请查询原任务记录。');
    if (p.runtime === 'Pi' && (defaultPi || linkedPi)) {
      p.projectId = projectIdSchema.nullable().parse(p.projectId ?? null);
      if (new Set(p.attachments).size !== p.attachments.length) throw fail(400, '附件不能重复。');
      if (p.projectId && !linkedPi) await projectFor(actor, p.projectId, 'read');
      const task = piSubagents.create(actor.id, p, (next, id, attachments) => {
        if (runtimeBindings.get(actor.id, 'server', p.id) || branches.pending(actor.id, p.id))
          throw fail(409, '委派对话编号已被使用，请另建任务。');
        options.unified?.()?.assertWritable(actor.id, { origin: 'server', nativeId: p.id }, { specializedPi: true });
        options.unified?.()?.assertProjectSelectable?.(actor, { origin: 'server', projectId: next.projectId });
        return {
          ...messageSchema.parse({ id, conversationId: next.id, input: next.input, projectId: next.projectId, attachments }),
          attachmentFiles: chatFiles.selected(actor.id, next.id, attachments),
          subagent: true,
          toolAllowlist: [
            'read', 'ask_user', 'chat_files', 'chat_read', 'web_search', 'fetch_content', 'get_search_content',
            ...(next.projectId ? ['project_list', 'project_read', 'project_search'] : []),
          ],
        };
      });
      json(202, { task });
      return true;
    }
    const { attachments, ...request } = p;
    if (attachments.length) throw fail(400, '此执行器暂不支持委派附件。');
    if (runtimes.length && !runtimes.includes(p.runtime) && !superagent.get(actor.id, p.id))
      throw fail(503, '此执行器尚未连接。');
    const task = superagent.create(actor.id, request);
    if(!existingDelegation) void subagentDispatcher.dispatch(actor.id, task.id);
    json(202, { task });
    return true;
  }
  const superagentTaskRoute = path.match(/^\/api\/superagent\/tasks\/([^/]+)$/);
  if (superagentTaskRoute && method === 'GET') {
    const id = uuid.parse(superagentTaskRoute[1]);
    options.superagentComputer?.()?.snapshot(actor.id);
    await options.superagentDph?.()?.refresh(actor.id);
    const task = superagent.get(actor.id, id);
    json(200, { task: task ? { ...task, ...options.superagentComputer?.()?.describe(actor.id, id), ...options.superagentDph?.()?.describe(actor.id,id) } : null });
    return true;
  }
  if (superagentTaskRoute && method === 'PATCH') {
    limit(`superagent-report:${actor.id}`, 60);
    const id = uuid.parse(superagentTaskRoute[1]);
    if (options.superagentDph?.()?.owns(actor.id,id)) throw fail(409,'此委派的状态由实际 DPH 执行器更新。');
    if (piSubagents.owns(actor.id, id)) throw fail(409, '此委派的状态由实际 Pi 执行器更新。');
    if (options.superagentComputer?.()?.owns(actor.id, id)) throw fail(409, '此委派的状态由实际电脑执行器更新。');
    const p = z.object({
      status: z.enum(['queued', 'running', 'waiting_user', 'succeeded', 'failed', 'unknown', 'cancelled']),
      revision: z.number().int().positive(),
      progress: z.number().int().min(0).max(100).optional(),
      report: z.string().max(12000).optional(),
      attention: z.string().max(12000).optional(),
    }).strict().parse(await body(req));
    json(200, { task: superagent.report(actor.id, id, p) });
    return true;
  }
  if (superagentTaskRoute && method === 'DELETE') {
    const p = z.object({ revision: z.number().int().positive() }).strict().parse(await body(req));
    const id = uuid.parse(superagentTaskRoute[1]);
    if (options.superagentDph?.()?.owns(actor.id,id) && superagent.get(actor.id,id)?.revision !== p.revision) throw fail(409,'委派状态已更新，请刷新后重试。');
    const computer = options.superagentComputer?.();
    const task = computer?.owns(actor.id, id)
      ? computer.stop(actor.id, id, p.revision)
      : piSubagents.owns(actor.id, id)
      ? await piSubagents.stop(actor.id, id, p.revision)
      : options.superagentDph?.()?.owns(actor.id,id) ? await subagentDispatcher.stop(actor.id,id) : superagent.stop(actor.id,id,p.revision);
    json(200, { task });
    return true;
  }
  return false;
}

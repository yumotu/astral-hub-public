import { z } from 'zod';
import { createHash } from 'node:crypto';
import { fail } from '../accounts.mjs';
import { rejectPiWork } from '../work-execution-policy.mjs';
import { questionReplySchema } from '../question-continuation.mjs';
import { uuid, messageSchema, projectIdSchema } from './schemas.mjs';

export async function piTaskRoutes({ path, method, req, url, json, actor, res }, {
  store, tasks, limit, body, isCleaning, bridge, assertDedicatedTask, assertDedicatedConversation,
  helperOperation, projectFor, accounts, conversationMetadata, activePi, sessionContext, principalFor,
}) {
  const sessionKey = (id) => createHash('sha256').update(`${actor.id}:${id}`).digest('hex');
  if (path === '/api/pi/tasks/updates' && method === 'GET') {
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(url.searchParams.get('after') || '0');
    const result = await tasks.changes(actor.id, after, req, res);
    if (!res.destroyed) json(200, result);
    return true;
  }
  if (path === '/api/pi/tasks' && method === 'GET') {
    json(200, tasks.snapshot(actor.id));
    return true;
  }
  const uiRoute = path.match(/^\/api\/pi\/tasks\/([^/]+)\/ui$/);
  const questionResumeRoute = path.match(/^\/api\/pi\/tasks\/([^/]+)\/question-resume$/);
  if (questionResumeRoute && method === 'POST') {
    const original = tasks.get(actor.id, uuid.parse(questionResumeRoute[1]));
    assertDedicatedTask(actor.id, original);
    limit(`pi-question-resume:${actor.id}`, 30);
    const p = questionReplySchema.parse(await body(req));
    json(202, {
      task: await tasks.resumeQuestion(actor.id, uuid.parse(questionResumeRoute[1]), p),
    });
    return true;
  }
  if (uiRoute && method === 'POST') {
    const id = uuid.parse(uiRoute[1]);
    const p = z
      .object({
        id: z.string().min(1).max(200),
        cancelled: z.boolean().optional(),
        confirmed: z.boolean().optional(),
        approval: z.enum(['once', 'exact', 'similar', '15m', '60m', 'full']).optional(),
        value: z.string().max(12000).optional(),
      })
      .strict()
      .parse(await body(req));
    assertDedicatedTask(actor.id, tasks.get(actor.id, id));
    limit(`pi-ui:${actor.id}`, 60);
    json(200, { task: await tasks.respond(actor.id, id, p) });
    return true;
  }
  const taskRoute = path.match(/^\/api\/pi\/tasks\/([^/]+)$/);
  if (taskRoute) {
    const id = uuid.parse(taskRoute[1]);
    if (method === 'GET') {
      const task = tasks.get(actor.id, id);
      if (!task) throw fail(404, '任务不存在。');
      json(200, { task });
      return true;
    }
    if (method === 'PATCH') {
      const p = z
        .object({
          input: z.string().trim().min(1).max(8000),
          revision: z.number().int().positive(),
        })
        .strict()
        .parse(await body(req));
      const task = tasks.get(actor.id, id);
      assertDedicatedTask(actor.id, task);
      if (task && isCleaning(actor.id, task.conversationId))
        throw fail(409, '临时对话正在清理，请重新打开后操作。');
      json(200, { task: tasks.edit(actor.id, id, p) });
      return true;
    }
    if (method === 'DELETE') {
      const old = tasks.get(actor.id, id);
      assertDedicatedTask(actor.id, old);
      json(200, { task: await tasks.stop(actor.id, id) });
      return true;
    }
  }
  if (['/api/pi/tasks', '/api/pi/submissions'].includes(path) && method === 'POST') {
    const auto = path === '/api/pi/submissions';
    const raw = (
      auto
        ? messageSchema.extend({
            deliveryPreference: z.enum(['queue', 'steer']).default('steer'),
          })
        : messageSchema
    ).parse(await body(req));
    const { deliveryPreference, ...clean } = raw;
    let p = clean;
    if (isCleaning(actor.id, p.conversationId))
      throw fail(409, '临时对话正在清理，请重新打开后发送。');
    const signature = JSON.stringify(raw);
    if (auto) {
      const receipt = store.db
        .prepare('SELECT input FROM pi_submission_receipts WHERE owner=? AND id=?')
        .get(actor.id, p.id);
      if (receipt) {
        if (receipt.input !== signature) throw fail(409, '这条发送请求已有不同内容。');
        const task = tasks.get(actor.id, p.id);
        if (!task) throw fail(409, '请求已有历史记录，不会重复执行。');
        json(200, { task });
        return true;
      }
    }
    const existing = tasks.get(actor.id, p.id);
    if (existing && !auto) {
      if (existing.input !== p.input || existing.conversationId !== p.conversationId ||
        existing.projectId !== p.projectId || existing.access !== p.access ||
        existing.mode !== p.mode || existing.parentId !== p.parentId ||
        existing.thinkingLevel !== p.thinkingLevel ||
        JSON.stringify(existing.attachments) !== JSON.stringify(p.attachments))
        throw fail(409, '此任务编号已用于其他内容。');
      json(200, { task: existing });
      return true;
    }
    rejectPiWork();
  }
  if (path === '/api/pi/skills') {
    if (method === 'GET') {
      const r = await bridge(actor.role === 'owner' ? '/skills?packages=1' : '/skills');
      json(200, {
        ...(actor.role === 'owner' ? { diagnostics: r.diagnostics, warning: r.warning } : {}),
        skills:
          actor.role === 'owner'
            ? r.skills
            : r.skills
                .filter((s) => s.enabled)
                .map(({ name, description }) => ({ name, description, enabled: true })),
      });
      return true;
    }
    if (method === 'POST') {
      if (actor.role !== 'owner') throw fail(403, '仅管理员可管理可执行技能。');
      const p = z
        .object({
          name: z
            .string()
            .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
            .max(64),
          description: z.string().trim().min(1).max(1024),
          instructions: z.string().max(60000),
          enabled: z.boolean(),
        })
        .strict()
        .parse(await body(req));
      json(200, await bridge('/skills', p));
      return true;
    }
  }
  const contextRoute = path.match(/^\/api\/pi\/conversations\/([^/]+)\/context$/);
  if (contextRoute && ['GET', 'POST'].includes(method)) {
    const id = uuid.parse(contextRoute[1]);
    assertDedicatedConversation(actor.id, id);
    const p =
      method === 'POST'
        ? z
            .object({
              contextWindow: z.number().int().positive().max(100000000).nullable().optional(),
              refresh: z.boolean().optional(),
            })
            .strict()
            .parse(await body(req))
        : {};
    limit(`pi-context:${actor.id}`, 30);
    if (p.refresh) limit(`pi-context-refresh:${actor.id}`, 6);
    json(
      200,
      await helperOperation(
        actor.id,
        id,
        () => bridge('/sessions/context', { sessionKey: sessionKey(id), ...p }, 15000),
        { operation: 'context' },
      ),
    );
    return true;
  }
  const nativeRoute = path.match(
    /^\/api\/pi\/conversations\/([^/]+)\/(inspect|compact|cancel)$/,
  );
  if (nativeRoute && method === 'POST') {
    const id = uuid.parse(nativeRoute[1]),
      action = nativeRoute[2];
    assertDedicatedConversation(actor.id, id);
    const p = z
      .object({
        projectId: projectIdSchema.nullable().optional(),
        access: z.enum(['read', 'edit']).default('read'),
      })
      .strict()
      .parse(await body(req));
    if (p.projectId) await projectFor(actor, p.projectId, p.access);
    const scope =
      accounts.piScope(actor.id, id) ||
      tasks.scope(actor.id, id) ||
      conversationMetadata.get(actor.id, id);
    if (scope && scope.projectId !== (p.projectId || null))
      throw fail(409, '对话的项目不一致。');
    if (action !== 'cancel' && activePi.has(`${actor.id}:${id}`))
      throw fail(409, '请等待当前请求结束。');
    limit(`pi-control:${actor.id}`, 20);
    const observation =
      action === 'inspect' || action === 'compact' ? sessionContext.begin(actor.id, id) : null;
    if (action !== 'cancel' && !observation) throw fail(409, '此对话已删除，请建立新对话。');
    const result = await helperOperation(
      actor.id,
      id,
      () =>
        bridge(
          action === 'cancel' ? '/cancel' : `/sessions/${action}`,
          {
            sessionKey: sessionKey(id),
            ownerId: actor.id,
            conversationId: id,
            canManageSkills: actor.role === 'owner',
            projectPrincipal: principalFor(actor),
            ...(p.projectId ? { projectId: p.projectId, access: p.access } : {}),
          },
          // Inspection starts a real Pi process and loads native packages.
          // Leave room for cold starts within the web client's 100s timeout;
          // cancellation keeps its shorter deadline and never retries work.
          action === 'compact' ? 190000 : action === 'inspect' ? 90000 : 15000,
        ),
      { operation: action },
    );
    if (observation) sessionContext.commit(actor.id, id, observation, result.context, action);
    json(
      200,
      action === 'inspect'
        ? { ...result, sessionContext: sessionContext.get(actor.id, id) }
        : result,
    );
    return true;
  }
  return false;
}

import { z } from 'zod';
import { fail } from '../accounts.mjs';
import { requireUser } from './access.mjs';
import { projectLabelSchema } from '../project-labels.mjs';
import { uuid, username, projectIdSchema } from './schemas.mjs';

export async function projectRoutes({ path, method, req, url, json, actor }, {
  store, bridge, principalFor, projectsFor, body, projectFor, limit, projectLabels, activePi, accounts,
}) {
  if (path === '/api/pi/projects' || path.startsWith('/api/pi/projects/')) {
    const projectBridge = (path, data, timeout = 10000) =>
      bridge(path, data, timeout, principalFor(actor));
    if (path === '/api/pi/projects' && method === 'GET') {
      json(200, await projectsFor(actor));
      return true;
    }
    if (path === '/api/pi/projects' && method === 'POST') {
      const p = z
        .object({
          name: z.string().trim().min(1).max(60),
          sourceId: projectIdSchema,
          path: z.string().min(1).max(500),
        })
        .strict()
        .parse(await body(req));
      const source = await projectFor(actor, p.sourceId, 'edit');
      if (actor.role !== 'owner' && (!source.userRoot || source.ownerId !== actor.id))
        throw fail(403, '只能在自己的用户名目录中新建项目。');
      json(201, await projectBridge('/projects', p));
      return true;
    }
    const labelRoute = path.match(/^\/api\/pi\/projects\/([^/]+)\/display-name$/);
    if (labelRoute && method === 'PUT') {
      requireUser(actor);
      limit('project-label:' + actor.id, 60);
      const id = projectIdSchema.parse(labelRoute[1]);
      await projectFor(actor, id);
      const p = projectLabelSchema.parse(await body(req));
      projectLabels.set(actor.id, 'server', id, p.name);
      json(200, { project: await projectFor(actor, id) });
      return true;
    }
    const memberRoute = path.match(/^\/api\/pi\/projects\/([^/]+)\/members$/);
    if (memberRoute) {
      if (actor.role !== 'owner') throw fail(403, '仅管理员可授权跨用户目录。');
      const id = projectIdSchema.parse(memberRoute[1]);
      await projectFor(actor, id);
      if (method === 'GET') {
        json(200, await projectBridge(`/projects/${id}/members`));
        return true;
      }
      if (method === 'POST') {
        const p = z
          .object({ username, access: z.enum(['read', 'edit']).nullable() })
          .strict()
          .parse(await body(req));
        const target = store.db
          .prepare("SELECT id,username FROM users WHERE username=? AND role='member'")
          .get(p.username);
        if (!target) throw fail(404, '请填写已注册的普通用户账号。');
        json(
          200,
          await projectBridge(`/projects/${id}/members`, {
            userId: target.id,
            username: target.username,
            access: p.access,
          }),
        );
        return true;
      }
    }
    const route = path.match(
      /^\/api\/pi\/projects\/([^/]+)\/(list|read|document|write|search|restore|diff|mkdir|grants)$/,
    );
    if (route) {
      const id = projectIdSchema.parse(route[1]),
        action = route[2];
      if (action === 'grants' && actor.role !== 'owner')
        throw fail(403, '仅管理员可增加跨目录授权。');
      await projectFor(
        actor,
        id,
        ['write', 'restore', 'mkdir'].includes(action) ? 'edit' : 'read',
      );
      if (method === 'POST' && action === 'write') {
        const p = z
          .object({
            path: z.string().min(1).max(500),
            content: z.string().max(262144),
            expectedHash: z.string().regex(/^(?:new|[a-f0-9]{64})$/),
          })
          .strict()
          .parse(await body(req));
        json(200, await projectBridge(`/projects/${id}/write`, p, 20000));
        return true;
      }
      if (method === 'POST' && ['mkdir', 'grants'].includes(action)) {
        const p = (
          action === 'mkdir'
            ? z.object({ path: z.string().min(1).max(500) }).strict()
            : z
                .object({
                  grants: z
                    .array(
                      z
                        .object({
                          projectId: projectIdSchema,
                          access: z.enum(['read', 'edit']),
                        })
                        .strict(),
                    )
                    .max(8),
                })
                .strict()
        ).parse(await body(req));
        json(200, await projectBridge(`/projects/${id}/${action}`, p));
        return true;
      }
      if (method === 'GET' && action !== 'restore') {
        const query = new URLSearchParams();
        for (const key of ['path', 'startLine', 'query']) {
          const v = url.searchParams.get(key);
          if (v !== null) {
            if (v.length > 500) throw fail(400, '查询内容过长。');
            query.set(key, v);
          }
        }
        json(200, await projectBridge(`/projects/${id}/${action}?${query}`));
        return true;
      }
      if (method === 'POST' && (action === 'restore' || action === 'diff')) {
        const p = z
          .object({ backupId: uuid })
          .strict()
          .parse(await body(req));
        if (activePi.size && action === 'restore') throw fail(409, '请等待 Pi 完成本次任务。');
        json(200, await projectBridge(`/projects/${id}/${action}`, p));
        return true;
      }
    }
  }
  const job = path.match(/^\/api\/pi\/jobs\/([^/]+)$/);
  if (job && method === 'GET') {
    const result = accounts.piJob(actor.id, uuid.parse(job[1]));
    if (!result) throw fail(404, '任务记录不存在。');
    json(200, { job: result });
    return true;
  }
  return false;
}

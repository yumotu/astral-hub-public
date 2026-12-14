import { z } from 'zod';
import { equal, fail } from '../accounts.mjs';
import { clientAddress } from '../client-address.mjs';
import { requireUser } from './access.mjs';
import { username, password, displayName } from './schemas.mjs';
import { superagentRoutes } from './superagent-routes.mjs';
import { assistanceRoutes } from './assistance-routes.mjs';
import { piTaskRoutes } from './pi-task-routes.mjs';
import { projectRoutes } from './project-routes.mjs';
import { accountRoutes } from './account-routes.mjs';
import { conversationRoutes } from './conversation-routes.mjs';

export async function beforeCommunity(req, url, json, { accounts, limit, options, body, token }) {
  const path = url.pathname;
  if (path === '/api/auth/status' && req.method === 'GET') {
    json(200, { initialized: accounts.initialized(), registration: 'invite' });
    return true;
  }
  if (
    ['/api/auth/bootstrap', '/api/auth/register', '/api/auth/login'].includes(path) &&
    req.method === 'POST'
  ) {
    limit(
      `auth:${clientAddress(req, options.trustedProxyIPs ?? process.env.TRUSTED_PROXY_IPS ?? '')}`,
      20,
      15 * 60000,
    );
    if (path.endsWith('/login')) {
      const p = z
        .object({ username, password: z.string().min(1).max(128) })
        .strict()
        .parse(await body(req));
      limit(`login:${p.username}`, 8, 15 * 60000);
      json(200, await accounts.login(p));
    } else if (path.endsWith('/bootstrap')) {
      const p = z
        .object({ username, password, displayName, adminToken: z.string().max(256) })
        .strict()
        .parse(await body(req));
      if (!equal(p.adminToken, token)) throw fail(403, '管理员令牌不正确。');
      json(201, await accounts.register(p, true));
    } else {
      const p = z
        .object({ username, password, displayName, invite: z.string().max(128) })
        .strict()
        .parse(await body(req));
      json(201, await accounts.register(p));
    }
    return true;
  }
  return false;
}

export function routeCommunity(req, url, json, actor, res, { superagent, assistance, piTasks, projects, accounts, conversations }) {
  const path = url.pathname,
    method = req.method;
  if (!['/api/auth/', '/api/social/', '/api/pi/', '/api/superagent/'].some((prefix) => path.startsWith(prefix)))
    return false;
  requireUser(actor);
  const request = { req, url, json, actor, res, path, method };
  if (path.startsWith('/api/superagent/')) return superagentRoutes(request, superagent);
  if (path === '/api/pi/assist' || path.startsWith('/api/pi/assist/'))
    return assistanceRoutes(request, assistance);
  if (path === '/api/pi/skills' || path === '/api/pi/tasks' || path.startsWith('/api/pi/tasks/') ||
      path === '/api/pi/submissions' || /^\/api\/pi\/conversations\/[^/]+\/(context|inspect|compact|cancel)$/.test(path))
    return piTaskRoutes(request, piTasks);
  if (path === '/api/pi/projects' || path.startsWith('/api/pi/projects/') || path.startsWith('/api/pi/jobs/'))
    return projectRoutes(request, projects);
  if (path.startsWith('/api/auth/') || path.startsWith('/api/social/')) return accountRoutes(request, accounts);
  return conversationRoutes(request, conversations);
}

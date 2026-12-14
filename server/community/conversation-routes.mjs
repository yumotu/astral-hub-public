import { z } from 'zod';
import { fail } from '../accounts.mjs';
import { piWorkRetired, rejectPiWork } from '../work-execution-policy.mjs';
import { serverPiRuntime } from '../agent-bindings.mjs';
import { conversationList } from '../../shared/pi-conversation-list.mjs';
import { agentCapabilities } from '../../shared/agent-runtime.mjs';
import { readUpload } from '../files.mjs';
import { uuid, projectIdSchema } from './schemas.mjs';

export async function conversationRoutes({ path, method, req, url, json, actor, res }, {
  store, accounts, tasks, conversationMetadata, branches, assertDedicatedConversation, body, projectFor,
  limit, helperOperation, chatFiles, activePi, sessionContext, assertHelperOpen, isCleaning, options, removeDedicatedHistory,
}) {
  if (path === '/api/pi/status' && method === 'GET') {
    json(200, {
      available: false,
      reason: piWorkRetired,
      agent: { backend: 'pi', transport: 'server', capabilities: agentCapabilities({}, piWorkRetired) },
    });
    return true;
  }
  if (path === '/api/pi/preferences') {
    if (method === 'PATCH') rejectPiWork();
    if (method === 'GET') {
      json(200, { preferences: conversationMetadata.preferences(actor.id) });
      return true;
    }
  }
  const listConversations = () =>
    conversationList({
      history: accounts.piConversations(actor.id),
      tasks: tasks.all(actor.id),
      metadata: conversationMetadata.list(actor.id),
    }).map((c) => ({
      ...c,
      runtime: serverPiRuntime(actor.id, c.id, c.projectId),
      branch: branches.info(actor.id, c.id),
    }));
  const forkRoute = path.match(/^\/api\/pi\/conversations\/([^/]+)\/fork$/);
  if (forkRoute && method === 'POST') {
    const source = uuid.parse(forkRoute[1]);
    assertDedicatedConversation(actor.id, source);
    const p = z
      .object({ id: uuid, turnId: uuid, position: z.enum(['before', 'after']) })
      .strict()
      .parse(await body(req));
    if (
      p.id === source ||
      tasks.all(actor.id).some((t) => t.conversationId === p.id) ||
      store.db
        .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
        .get(actor.id, p.id)
    )
      throw fail(409, '目标对话已存在或已删除。');
    const original = accounts.piTurn(actor.id, p.turnId);
    const live = tasks.get(actor.id, p.turnId);
    if (original?.project_id || live?.projectId)
      await projectFor(
        actor,
        original?.project_id || live.projectId,
        original?.access || live?.access || 'read',
      );
    limit(`pi-fork:${actor.id}`, 15);
    const result = await helperOperation(
      actor.id,
      source,
      () => branches.create(actor.id, source, p, live),
      { operation: 'fork' },
    );
    json(201, { ...result, conversation: listConversations().find((c) => c.id === p.id) });
    return true;
  }
  if (path === '/api/pi/conversations' && method === 'GET') {
    const archived = z
      .enum(['exclude', 'include', 'only'])
      .parse(url.searchParams.get('archived') || 'exclude');
    json(200, {
      conversations: listConversations().filter(
        (c) => archived === 'include' || (archived === 'only' ? !!c.archivedAt : !c.archivedAt),
      ),
    });
    return true;
  }
  if (path === '/api/pi/conversations' && method === 'POST') {
    const p = z.object({
      id: uuid,
      projectId: projectIdSchema.nullable().optional(),
      access: z.enum(['read', 'edit']).default('read'),
    }).strict().parse(await body(req));
    const existing = listConversations().find((conversation) => conversation.id === p.id);
    if (!existing) rejectPiWork();
    if (p.projectId !== undefined && (existing.projectId || null) !== p.projectId)
      throw fail(409, '此对话已绑定其他项目。');
    json(200, { conversation: existing });
    return true;
  }
  const fileRoute = path.match(/^\/api\/pi\/conversations\/([^/]+)\/files(?:\/([^/]+))?$/);
  if (fileRoute) {
    const conversationId = uuid.parse(fileRoute[1]);
    if (fileRoute[2] && method === 'GET') {
      await chatFiles.download(actor.id, conversationId, uuid.parse(fileRoute[2]), res);
      return true;
    }
    if (fileRoute[2] && method === 'DELETE') {
      assertDedicatedConversation(actor.id, conversationId);
      if (
        activePi.has(`${actor.id}:${conversationId}`) ||
        tasks.live(actor.id, conversationId).length
      )
        throw fail(409, '请等待当前回复和队列结束。');
      await chatFiles.remove(actor.id, conversationId, uuid.parse(fileRoute[2]));
      json(200, { ok: true });
      return true;
    }
    if (!fileRoute[2] && method === 'GET') {
      json(200, { files: chatFiles.list(actor.id, conversationId) });
      return true;
    }
    if (!fileRoute[2] && method === 'POST') {
      if (accounts.piScope(actor.id, conversationId) || tasks.scope(actor.id, conversationId) ||
        conversationMetadata.get(actor.id, conversationId))
        assertDedicatedConversation(actor.id, conversationId);
      limit(`upload:${actor.id}`, 20);
      const name = z.string().min(1).max(160).parse(url.searchParams.get('name'));
      json(
        201,
        await helperOperation(
          actor.id,
          conversationId,
          async () => ({
            file: await chatFiles.save(actor.id, conversationId, name, await readUpload(req)),
          }),
          { native: false },
        ),
      );
      return true;
    }
  }
  const conversation = path.match(/^\/api\/pi\/conversations\/([^/]+)$/);
  if (conversation) {
    const id = uuid.parse(conversation[1]);
    if (method === 'GET') {
      const before = url.searchParams.has('before')
        ? z.coerce.number().int().positive().parse(url.searchParams.get('before'))
        : Number.MAX_SAFE_INTEGER;
      json(200, {
        turns: accounts.piHistory(actor.id, id, before),
        conversation: listConversations().find((c) => c.id === id) || null,
        sessionContext: sessionContext.get(actor.id, id),
      });
      return true;
    }
    if (method === 'PATCH') {
      assertHelperOpen(actor.id, id);
      if (isCleaning(actor.id, id))
        throw fail(409, '临时对话正在清理，请重新打开后操作。');
      const p = z
        .object({
          title: z.string().trim().min(1).max(120).optional(),
          pinned: z.boolean().optional(),
          archived: z.boolean().optional(),
        })
        .strict()
        .refine((value) => Object.keys(value).length > 0)
        .parse(await body(req));
      const existing = listConversations().find((c) => c.id === id);
      if (!existing) throw fail(404, '对话不存在。');
      if (isCleaning(actor.id, id))
        throw fail(409, '临时对话正在清理，请重新打开后操作。');
      limit(`pi-conversation-update:${actor.id}`, 60);
      conversationMetadata.create(actor.id, id, existing);
      conversationMetadata.patch(actor.id, id, p);
      if (p.archived === false)
        store.db
          .prepare('UPDATE pi_assistance_lifetimes SET retained=1 WHERE owner=? AND id=?')
          .run(actor.id, id);
      await options.unified?.()?.nativePatch(actor, { origin: 'server', nativeId: id }, p);
      json(200, { conversation: listConversations().find((c) => c.id === id) });
      return true;
    }
    if (method === 'DELETE') {
      assertDedicatedConversation(actor.id, id);
      if (isCleaning(actor.id, id))
        throw fail(409, '临时对话正在清理，请稍后再操作。');
      const manager = options.unified?.(),
        ref = { origin: 'server', nativeId: id };
      manager?.assertNativeDelete(actor.id, ref);
      if (
        store.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='relay_conversations'",
          )
          .get() &&
        store.db
          .prepare('SELECT 1 FROM relay_conversations WHERE id=? AND owner=?')
          .get(id, actor.id)
      )
        throw fail(409, '请在电脑对话中管理这段历史。');
      await removeDedicatedHistory(actor.id, id);
      json(200, { ok: true });
      return true;
    }
  }
  if (path === '/api/pi/message' && method === 'POST') {
    const p = z
      .object({
        id: uuid,
        conversationId: uuid,
        input: z.string().trim().min(1).max(8000),
        projectId: projectIdSchema.nullable().optional(),
        access: z.enum(['read', 'edit']).default('read'),
        stream: z.boolean().optional(),
        thinking: z.boolean().optional(),
        thinkingLevel: z.enum(['off', 'low', 'high', 'max']).optional(),
        attachments: z.array(uuid).max(8).default([]),
      })
      .strict()
      .parse(await body(req));
    if (
      isCleaning(actor.id, p.conversationId) ||
      store.db
        .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
        .get(actor.id, p.conversationId)
    )
      throw fail(409, '临时对话已关闭或正在清理，请重新打开后发送。');
    const old = accounts.piTurn(actor.id, p.id);
    if (old) {
      if (
        old.conversation_id !== p.conversationId ||
        old.input !== p.input ||
        (old.project_id || null) !== (p.projectId || null) ||
        (old.access || 'read') !== p.access ||
        JSON.stringify(JSON.parse(old.attachments || '[]').map((f) => f.id)) !==
          JSON.stringify(p.attachments)
      )
        throw fail(409, '这条请求已存在不同内容。');
      json(200, { turns: accounts.piHistory(actor.id, p.conversationId) });
      return true;
    }
    rejectPiWork();
  }
  return false;
}

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { fail } from '../accounts.mjs';
import { assistanceSourceSchema, assistancePrompt } from '../assistance-context.mjs';
import { messageSchema, uuid } from './schemas.mjs';

export function createAssistance({
  store, limit, assistanceContext, accounts, tasks, conversationMetadata, piReady,
  parentIdentity, helperClosed, assertHelperOpen, touchHelper,
  isCleaning, pendingCleanup, removeDedicatedHistory, helperLifetime, refreshHelper, expireHelper,
}) {
  const lifetimeSchema = z
    .object({
      source: assistanceSourceSchema,
      ttlHours: z.union([z.literal(1), z.literal(6), z.literal(24), z.literal(168)]),
    })
    .strict();
  async function cleanupHelper(owner, input) {
    const p = z.object({ source: assistanceSourceSchema }).strict().parse(input);
    limit(`pi-assist-cleanup:${owner}`, 30);
    await assistanceContext.read(owner, p.source);
    const parent = parentIdentity(owner, p.source);
    const bound = [parent.key, ...parent.aliases]
      .map((key) =>
        store.db
          .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
          .get(owner, key),
      )
      .find(Boolean);
    if (bound) {
      if (!helperClosed(owner, bound.id)) throw fail(409, '当前临时对话无需恢复清理。');
      await removeDedicatedHistory(owner, bound.id, { join: true });
    }
    return lifetimeStatus(owner, p);
  }
  async function lifetimePreferences(owner, input) {
    const p = lifetimeSchema.parse(input);
    limit(`pi-assist-preferences:${owner}`, 60);
    await assistanceContext.read(owner, p.source);
    const parent = parentIdentity(owner, p.source);
    // A helper may still be reserved by its original native key when its
    // parent first enters unified navigation. Reuse that reservation exactly
    // as the status/open paths do; changing a preference must renew it too.
    const find = () =>
      [parent.key, ...parent.aliases]
        .map((key) =>
          store.db
            .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
            .get(owner, key),
        )
        .find(Boolean);
    const bound = find();
    if (bound && isCleaning(owner, bound.id))
      await pendingCleanup(owner, bound.id);
    const stillBound = find();
    if (stillBound) assertHelperOpen(owner, stillBound.id);
    store.db
      .prepare(
        `INSERT INTO pi_assistance_preferences VALUES(?,?,?) ON CONFLICT(owner,parent_key) DO UPDATE SET ttl_hours=excluded.ttl_hours`,
      )
      .run(owner, parent.key, p.ttlHours);
    for (const alias of parent.aliases)
      store.db
        .prepare(
          `INSERT INTO pi_assistance_preferences VALUES(?,?,?) ON CONFLICT(owner,parent_key) DO UPDATE SET ttl_hours=excluded.ttl_hours`,
        )
        .run(owner, alias, p.ttlHours);
    const current = find();
    if (current) touchHelper(owner, current.id);
    return current
      ? helperLifetime(owner, current.id, parent)
      : { ttlHours: p.ttlHours, expiresAt: null, saved: false };
  }
  async function lifetimeStatus(owner, input) {
    const p = z.object({ source: assistanceSourceSchema }).strict().parse(input);
    limit(`pi-assist-status:${owner}`, 60);
    await assistanceContext.read(owner, p.source);
    const parent = parentIdentity(owner, p.source);
    const keys = [parent.key, ...parent.aliases];
    const find = () =>
      keys
        .map((key) =>
          store.db
            .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
            .get(owner, key),
        )
        .find(Boolean);
    const before = find();
    if (before) await refreshHelper(owner, before.id);
    const bound = find();
    return {
      conversationId: bound?.id || null,
      cleanupPending: !!bound && helperClosed(owner, bound.id),
      ...helperLifetime(owner, bound?.id || '', parent),
      expiredConversationIds: [
        ...new Set(
          keys.flatMap((key) =>
            store.db
              .prepare(
                'SELECT id FROM pi_assistance_expirations WHERE owner=? AND parent_key=? ORDER BY expired_at DESC LIMIT 2000',
              )
              .all(owner, key)
              .map((row) => row.id),
          ),
        ),
      ],
    };
  }
  async function selectionSession(owner, input) {
    const p = z.object({ source: assistanceSourceSchema }).strict().parse(input);
    limit(`pi-assist-session:${owner}`, 60);
    // Opening/reopening is a read operation: validate every original location,
    // but never submit a task or grant main-conversation tools to the helper.
    await assistanceContext.read(owner, p.source);
    const parent = parentIdentity(owner, p.source);
    let bound = store.db
      .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
      .get(owner, parent.key);
    if (bound) {
      await refreshHelper(owner, bound.id);
      bound = store.db
        .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
        .get(owner, parent.key);
    }
    if (!bound) {
      const old = store.db
        .prepare(
          `SELECT s.id,s.source FROM pi_assistance_sources s
        JOIN pi_assistance_conversations c ON c.owner=s.owner AND c.id=s.id AND c.kind='selection'
        WHERE s.owner=?
        ORDER BY s.rowid DESC`,
        )
        .all(owner)
        .find((row) => parentIdentity(owner, JSON.parse(row.source)).key === parent.key);
      // A main chat may enter unified navigation after its helper was opened.
      // Reuse its reserved native binding even before the first helper message.
      const reserved = parent.aliases
        .map((key) =>
          store.db
            .prepare('SELECT p.id FROM pi_assistance_parents p WHERE p.owner=? AND p.parent_key=?')
            .get(owner, key),
        )
        .find(Boolean);
      const id = reserved?.id || old?.id || randomUUID();
      store.db
        .prepare('INSERT INTO pi_assistance_parents(owner,parent_key,id) VALUES(?,?,?)')
        .run(owner, parent.key, id);
      bound = { id };
    }
    // Migration of a legacy or native-only reservation must apply the same
    // expiry check as a binding that was already indexed by display ID.
    await refreshHelper(owner, bound.id);
    // A confirmed expiry removes the binding. A tombstone alone never does.
    bound = store.db
      .prepare('SELECT id FROM pi_assistance_parents WHERE owner=? AND parent_key=?')
      .get(owner, parent.key);
    if (!bound) {
      bound = { id: randomUUID() };
      store.db
        .prepare('INSERT INTO pi_assistance_parents VALUES(?,?,?)')
        .run(owner, parent.key, bound.id);
    }
    const cleanupPending = helperClosed(owner, bound.id);
    if (!cleanupPending) touchHelper(owner, bound.id);
    const source = store.db
      .prepare('SELECT source FROM pi_assistance_sources WHERE owner=? AND id=?')
      .get(owner, bound.id);
    return {
      conversationId: bound.id,
      cleanupPending,
      source: source ? JSON.parse(source.source) : parent.source,
      turns: accounts.piHistory(owner, bound.id),
      tasks: tasks.all(owner).filter((task) => task.conversationId === bound.id),
      ...helperLifetime(owner, bound.id, parent),
      expiredConversationIds: store.db
        .prepare(
          'SELECT id FROM pi_assistance_expirations WHERE owner=? AND parent_key=? ORDER BY expired_at DESC LIMIT 2000',
        )
        .all(owner, parent.key)
        .map((row) => row.id),
    };
  }
  async function assist(owner, input) {
    const p = z
      .object({
        id: uuid,
        conversationId: uuid,
        input: z.string().trim().min(1).max(8000),
        kind: z.enum(['selection', 'mail', 'mail-manage']),
        source: assistanceSourceSchema.optional(),
      })
      .strict()
      .parse(input);
    if (isCleaning(owner, p.conversationId))
      throw fail(409, '临时对话正在清理，请重新打开后发送。');
    if (!piReady) throw fail(503, '远程 Pi 尚未配置。');
    if (
      p.source &&
      (p.kind !== 'selection' || (p.source.origin === 'server' && p.source.id === p.conversationId))
    )
      throw fail(400, '临时对话来源无效。');
    if (
      p.kind === 'selection' &&
      store.db
        .prepare('SELECT 1 FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
        .get(owner, p.conversationId)
    )
      await expireHelper(owner, p.conversationId);
    if (
      store.db
        .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
        .get(owner, p.conversationId)
    )
      throw fail(409, '此临时对话已删除。');
    let existing = store.db
      .prepare('SELECT kind FROM pi_assistance_conversations WHERE owner=? AND id=?')
      .get(owner, p.conversationId);
    if (existing && existing.kind !== p.kind) throw fail(409, '临时对话用途不匹配。');
    const sourceRow = store.db
      .prepare('SELECT source FROM pi_assistance_sources WHERE owner=? AND id=?')
      .get(owner, p.conversationId);
    const source = sourceRow ? JSON.parse(sourceRow.source) : p.source || null;
    const assertReservation = () => {
      const reservations = store.db
        .prepare('SELECT parent_key FROM pi_assistance_parents WHERE owner=? AND id=?')
        .all(owner, p.conversationId);
      if (!reservations.length) return;
      if (p.kind !== 'selection' || !source) throw fail(409, '临时对话不能更换所属主对话或用途。');
      const parent = parentIdentity(owner, source),
        keys = new Set([parent.key, ...parent.aliases]);
      if (reservations.some((row) => !keys.has(row.parent_key)))
        throw fail(409, '临时对话不能更换所属主对话。');
    };
    assertReservation();
    if (sourceRow && p.source && JSON.stringify(source) !== JSON.stringify(p.source))
      throw fail(409, '临时对话不能更换所属主对话。');
    if (existing && !sourceRow && p.source) throw fail(409, '已有临时对话不能更换来源。');
    const acceptedTask = () => {
      const oldTask = tasks.get(owner, p.id);
      if (!oldTask) return null;
      if (
        oldTask.conversationId !== p.conversationId ||
        oldTask.input !== p.input ||
        oldTask.assistance !== p.kind ||
        JSON.stringify(oldTask.assistanceSource || null) !== JSON.stringify(source)
      )
        throw fail(409, '这条请求已存在不同内容。');
      return oldTask;
    };
    const oldTask = acceptedTask();
    if (oldTask) return oldTask;
    const snapshot = source ? await assistanceContext.read(owner, source) : null;
    assistancePrompt(p.input, snapshot);
    // Parent-project verification can await a bridge request. Another first
    // submission may have bound this helper meanwhile; recheck before creating
    // anything, and return the accepted task for an identical concurrent retry.
    existing = store.db
      .prepare('SELECT kind FROM pi_assistance_conversations WHERE owner=? AND id=?')
      .get(owner, p.conversationId);
    const currentSource = store.db
      .prepare('SELECT source FROM pi_assistance_sources WHERE owner=? AND id=?')
      .get(owner, p.conversationId);
    if (existing && existing.kind !== p.kind) throw fail(409, '临时对话用途不匹配。');
    if (
      (currentSource &&
        JSON.stringify(JSON.parse(currentSource.source)) !== JSON.stringify(source)) ||
      (existing && !currentSource && source)
    )
      throw fail(409, '临时对话不能更换所属主对话。');
    if (
      store.db
        .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
        .get(owner, p.conversationId)
    )
      throw fail(409, '此临时对话已删除。');
    assertReservation();
    const concurrentTask = acceptedTask();
    if (concurrentTask) return concurrentTask;
    if (isCleaning(owner, p.conversationId))
      throw fail(409, '临时对话正在清理，请重新打开后发送。');
    if (
      !existing &&
      (conversationMetadata.get(owner, p.conversationId) ||
        accounts.piScope(owner, p.conversationId))
    )
      throw fail(409, '请为辅助对话使用独立上下文。');
    if (!existing) {
      conversationMetadata.create(owner, p.conversationId);
      conversationMetadata.patch(owner, p.conversationId, {
        title:
          p.kind === 'mail'
            ? '邮件撰写助手'
            : p.kind === 'mail-manage'
              ? '邮件管理助手'
              : '划选临时对话',
        archived: true,
      });
      store.db
        .prepare('INSERT INTO pi_assistance_conversations VALUES(?,?,?)')
        .run(owner, p.conversationId, p.kind);
      if (source)
        store.db
          .prepare('INSERT INTO pi_assistance_sources VALUES(?,?,?)')
          .run(owner, p.conversationId, JSON.stringify(source));
    }
    limit(`pi-assist:${owner}`, 20);
    const task = tasks.add(owner, {
      ...messageSchema.parse({ id: p.id, conversationId: p.conversationId, input: p.input }),
      assistance: p.kind,
      ...(source ? { assistanceSource: source } : {}),
      toolAllowlist: p.kind === 'mail-manage' ? ['mail_manage'] : [],
    });
    if (p.kind === 'selection') touchHelper(owner, p.conversationId);
    return task;
  }
  return { cleanupHelper, lifetimePreferences, lifetimeStatus, selectionSession, assist };
}

import { z } from 'zod';
import { createHash } from 'node:crypto';
import { fail } from '../accounts.mjs';
import { piWorkRetired, rejectPiWork } from '../work-execution-policy.mjs';
import { serverPiRuntime } from '../agent-bindings.mjs';
import { createPiTasks } from '../pi-tasks.mjs';
import { createPiBranches } from '../pi-branches.mjs';
import { createSuperAgentPi } from '../superagent-pi.mjs';
import { decodeExportFiles } from '../file-exports.mjs';
import { deliverPiSteering } from '../work-pi-steering.mjs';
import { personalAppTools, personalScheduledTools } from '../personal-app-tools.mjs';
import { assistancePrompt } from '../assistance-context.mjs';
import { toolsSchema } from './schemas.mjs';
import { keyFor } from './pi-bridge.mjs';

export function createCommunityPiTasks({
  store, options, accounts, conversationMetadata, runtimeBindings, titles, sessionContext,
  chatFiles, superagent, subagentDispatcher, piReady, activePi, limits, assistanceContext,
  bridge, streamBridge, projectFor, principalFor, isCleaning, recordHelperActivity,
}) {
  let piSubagents;
  const dedicatedTask = (owner, task) => !!(
    task?.assistance || task?.subagent ||
    (task?.resumeQuestion && piSubagents?.owns(owner, task.conversationId))
  );
  function assertDedicatedTask(owner, task) {
    if (task && !dedicatedTask(owner, task)) rejectPiWork();
  }
  function isDedicatedConversation(owner, id, { includeExpired = false } = {}) {
    // The first native request can precede the first prompt. Only reservations
    // allocated by the server for this account qualify as helper conversations.
    const bound = store.db.prepare(
      'SELECT 1 FROM pi_assistance_conversations WHERE owner=? AND id=? UNION ALL ' +
      'SELECT 1 FROM pi_assistance_parents WHERE owner=? AND id=? LIMIT 1',
    ).get(owner, id, owner, id);
    return Boolean(bound || piSubagents?.owns(owner, id) || (includeExpired && store.db.prepare(
      'SELECT 1 FROM pi_assistance_expirations WHERE owner=? AND id=? LIMIT 1',
    ).get(owner, id)));
  }
  function assertDedicatedConversation(owner, id) {
    if (!isDedicatedConversation(owner, id, { includeExpired: true })) rejectPiWork();
  }
  const concurrency = limits.maxConcurrent;
  const activeFor = (owner) => [...activePi].filter((key) => key.startsWith(owner + ':')).length;
  const branches = createPiBranches(store.db, {
    accounts,
    metadata: conversationMetadata,
    chatFiles,
    superagent,
    subagentDispatcher,
    forkNative: async ({ owner, source, target, ...p }) => {
      const sourceRuntime = runtimeBindings.get(owner, 'server', source);
      if (sourceRuntime) {
        runtimeBindings.assert(
          owner,
          'server',
          source,
          serverPiRuntime(owner, source, sourceRuntime.projectId),
        );
        runtimeBindings.assert(
          owner,
          'server',
          target,
          serverPiRuntime(owner, target, sourceRuntime.projectId),
        );
      }
      const health = await bridge('/health');
      if (!health.nativeSessions) return { native: false };
      return bridge(
        '/sessions/fork',
        { ...p, sourceKey: keyFor(owner, source), targetKey: keyFor(owner, target) },
        30000,
      );
    },
  });
  const tasks = createPiTasks(store.db, {
    onEvent: (owner, task, event) => {
      recordHelperActivity(owner, task);
      piSubagents?.onEvent(owner, task, event);
      options.notifications?.task(owner, task, event);
    },
    maxConcurrent: concurrency,
    maxConcurrentPerUser: limits.maxConcurrentPerUser,
    activeCount: activeFor,
    retired: (owner, task) => dedicatedTask(owner, task) ? null : piWorkRetired,
    available: (owner, task) =>
      piReady &&
      activePi.size < concurrency &&
      !activePi.has(`${owner}:${task.conversationId}`) &&
      !isCleaning(owner, task.conversationId),
    completed: (owner, id) =>
      accounts.piTurn(owner, id) ||
      store.db
        .prepare(
          "SELECT 1 FROM pi_turns,json_each(COALESCE(supplements,'[]')) WHERE owner=? AND json_extract(json_each.value,'$.id')=? LIMIT 1",
        )
        .get(owner, id),
    cancel: async (owner, task) => {
      assertDedicatedTask(owner, task);
      await options.terminals?.revoke(owner, task.id);
      options.sandboxNetwork?.revokeTask(owner, task.id);
      options.mailAgent?.revoke(owner, task.id);
      options.appFunctions?.revoke(owner, task.id);
      return bridge('/cancel', { sessionKey: keyFor(owner, task.conversationId) });
    },
    respond: async (owner, task, response) => {
      assertDedicatedTask(owner, task);
      if (await options.terminals?.respond(owner, task, response)) return;
      if (await options.mailAgent?.respond(owner, task, response)) return;
      return bridge('/ui-response', {
        sessionKey: keyFor(owner, task.conversationId),
        requestId: task.id,
        ...response,
      });
    },
    prepareQuestionResume: async (owner, task) => {
      assertDedicatedTask(owner, task);
      const actor = accounts.profile(owner);
      if (task.projectId) await projectFor(actor, task.projectId, task.access);
      chatFiles.selected(owner, task.conversationId, task.attachments);
      await bridge('/cancel', {
        sessionKey: keyFor(owner, task.conversationId),
        requestId: task.id,
      });
      if (task.projectId) await projectFor(accounts.profile(owner), task.projectId, task.access);
      chatFiles.selected(owner, task.conversationId, task.attachments);
    },
    async steer(owner, task) {
      assertDedicatedTask(owner, task);
      return deliverPiSteering(task, {
        parent: () => tasks.get(owner, task.parentId),
        active: () => activePi.has(`${owner}:${task.conversationId}`),
        prepare: () => ({
          sessionKey: keyFor(owner, task.conversationId),
          requestId: task.parentId,
          id: task.id,
          input: task.input,
          attachmentIds: task.attachments,
          files: chatFiles.modelFiles(owner, task.conversationId, task.attachments),
        }),
        send: (payload) => bridge('/steer', payload, 20000),
      });
    },
    async run(owner, p, event) {
      assertDedicatedTask(owner, p);
      if (isCleaning(owner, p.conversationId))
        throw fail(409, '临时对话正在清理，请重新打开后发送。');
      activePi.add(`${owner}:${p.conversationId}`);
      const subagent = p.subagent || (p.resumeQuestion && piSubagents?.owns(owner, p.conversationId));
      const fullChat = !p.assistance && !subagent;
      const cycleContext = subagent ? options.cycleContext?.(owner, p.conversationId) : null;
      const goalAccess = fullChat ? options.goals?.grant(owner, p) : null;
      const sandboxAccess = fullChat ? options.sandboxNetwork?.scope(owner, p) : null;
      const appAccess = p.assistance
        ? null
        : options.appFunctions?.scope(owner, p, subagent ? { allowlist: cycleContext ? personalScheduledTools : personalAppTools } : undefined);
      const toolAllowlist =
        subagent && appAccess ? [...(p.toolAllowlist ?? []), 'app_functions'] : p.toolAllowlist;
      const mailAccess =
        fullChat || p.assistance === 'mail-manage'
          ? options.mailAgent?.scope(owner, p, (e) => tasks.approvalEvent(owner, p.id, e))
          : null;
      try {
        const actor = accounts.profile(owner);
        const canManage = fullChat && actor.role === 'owner';
        const hostAccess = canManage
          ? options.terminals?.scope(owner, p, (e) => tasks.approvalEvent(owner, p.id, e))
          : undefined;
        if (p.projectId) {
          await projectFor(actor, p.projectId, p.access);
        }
        const parentContext = p.assistanceSource
          ? await assistanceContext.read(owner, p.assistanceSource)
          : null;
        const attachments = chatFiles.selected(owner, p.conversationId, p.attachments);
        const files = chatFiles.modelFiles(owner, p.conversationId, p.attachments);
        let previous = [];
        if (subagent) previous = cycleContext ? [] : piSubagents.history(owner, p.conversationId);
        else if (fullChat)
          previous = (await options.unified?.()?.handoff(owner, { origin: 'server', nativeId: p.conversationId })) || [];
        const result = await streamBridge(
          {
            canManageSkills: canManage,
            projectPrincipal: principalFor(actor),
            ...(goalAccess ? { goalAccess: { url: goalAccess.url, token: goalAccess.token } } : {}),
            ...(hostAccess ? { hostAccess } : {}),
            ...(sandboxAccess
              ? { sandboxAccess: { url: sandboxAccess.url, token: sandboxAccess.token } }
              : {}),
            ...(appAccess ? { appAccess: { url: appAccess.url, token: appAccess.token } } : {}),
            ...(mailAccess ? { mailAccess: { url: mailAccess.url, token: mailAccess.token } } : {}),
            sessionKey: keyFor(owner, p.conversationId),
            ownerId: owner,
            conversationId: p.conversationId,
            requestId: p.id,
            input: assistancePrompt(p.input, parentContext),
            ...(p.resumeQuestion ? { resumeQuestion: p.resumeQuestion } : {}),
            history: [...previous, ...accounts.piTranscript(owner, p.conversationId)],
            thinkingLevel: p.thinkingLevel,
            files: subagent ? files.filter((file) => p.attachments.includes(file.id)) : files,
            attachmentIds: p.attachments,
            ...(toolAllowlist ? { toolAllowlist } : {}),
            ...(p.projectId ? { projectId: p.projectId, access: p.access } : {}),
          },
          null,
          event,
        );
        const output = z.string().trim().min(1).max(48000).parse(result.output);
        const tools = toolsSchema.parse(result.tools || []);
        const artifacts = [];
        for (const [i, file] of decodeExportFiles(result.exports).entries()) {
          const hex = createHash('sha256').update(`${owner}:${p.id}:${i}`).digest('hex');
          const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
          artifacts.push(await chatFiles.save(owner, p.conversationId, file.name, file.bytes, id));
        }
        const supplements = tasks
          .all(owner)
          .filter((t) => t.parentId === p.id && t.status === 'applied')
          .map((t) => ({
            id: t.id,
            input: t.input,
            attachments: chatFiles.selected(owner, t.conversationId, t.attachments),
          }));
        const timeline = tasks.get(owner, p.id)?.timeline || [];
        if (
          timeline.length &&
          !timeline.some((item) => item.kind === 'text' && item.text.trim() === output.trim())
        )
          timeline.push({ kind: 'text', text: output });
        const current = tasks.get(owner, p.id);
        const execution = {
          startedAt: current?.startedAt,
          finishedAt: new Date().toISOString(),
          metrics: current?.metrics,
          context: result.context || null,
          runtimeWarnings: current?.runtimeWarnings || [],
        };
        accounts.savePiTurn(
          owner,
          { ...p, attachments, artifacts, supplements, execution },
          output,
          tools,
          (result.thinking || '').slice(0, 48000),
          timeline,
        );
        sessionContext.task(owner, p.conversationId, result.context);
        if (!p.assistance) {
          conversationMetadata.create(owner, p.conversationId, p);
          if (!subagent) titles.consider(owner, p, output);
        }
        return {
          output,
          artifacts,
          thinking: (result.thinking || '').slice(0, 48000),
          tools,
          timeline,
          context: result.context || null,
          execution,
        };
      } finally {
        goalAccess?.revoke();
        sandboxAccess?.revoke();
        mailAccess?.revoke();
        appAccess?.revoke();
        await options.terminals?.revoke(owner, p.id);
        activePi.delete(`${owner}:${p.conversationId}`);
      }
    },
  });
  piSubagents = createSuperAgentPi(store.db, {
    ledger: superagent,
    tasks,
    storedOutput: (owner, id) => accounts.piTurn(owner, id)?.output,
    knownRequest: (owner, id) => accounts.piTurn(owner, id) || accounts.piJob(owner, id),
    saveConversation: (owner, task) => {
      conversationMetadata.create(owner, task.id, { projectId: task.projectId, access: 'read' });
      conversationMetadata.seedTitle(owner, task.id, task.title.slice(0, 80));
    },
  });
  return { branches, tasks, piSubagents, assertDedicatedTask, isDedicatedConversation, assertDedicatedConversation };
}

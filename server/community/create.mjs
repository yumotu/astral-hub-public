import { createAccounts, fail } from '../accounts.mjs';
import { migrate } from '../migrations/index.mjs';
import { initializeAssistanceLifetimes } from '../migrations/startup.mjs';
import { createChatFiles } from '../files.mjs';
import { cronAction } from '../schedule-actions.mjs';
import { createPiConversations } from '../pi-conversations.mjs';
import { createPiTitles } from '../pi-titles.mjs';
import { createPiSessionContext } from '../pi-session-context.mjs';
import { concurrencyLimits } from '../../deploy/pi/concurrency.mjs';
import { createProjectLabels } from '../project-labels.mjs';
import { createAgentBindings } from '../agent-bindings.mjs';
import { createSuperAgent } from '../superagent.mjs';
import { createSubagentDispatcher } from '../subagent-dispatcher.mjs';
import { createAssistanceContext } from '../assistance-context.mjs';
import { createRateLimit } from './access.mjs';
import { createPiBridge } from './pi-bridge.mjs';
import { createCommunityPiTasks } from './pi-tasks.mjs';
import { createAssistanceStore } from './assistance-store.mjs';
import { createAssistanceLifecycle } from './assistance-lifecycle.mjs';
import { createAssistance } from './assistance.mjs';
import { createUnifiedList } from './conversation-store.mjs';
import { beforeCommunity, routeCommunity } from './routes.mjs';

export function createCommunity(store, { token, body, options = {} }) {
  const now = options.now || Date.now;
  migrate(store.db);
  const accounts = createAccounts(store.db, { now: options.now });
  const projectLabels = createProjectLabels(store.db);
  const conversationMetadata = createPiConversations(store.db, { now: options.now });
  const runtimeBindings = createAgentBindings(store.db);
  const titles = createPiTitles(conversationMetadata, options.generateTitle);
  const sessionContext = createPiSessionContext(store.db, { now: options.now });
  const chatFiles = createChatFiles(store.db, {
    root: options.filesDir,
    piRoot: options.piUploadsRoot ?? options.filesDir,
  });
  const pi = options.piConfig ?? {
    url: process.env.PI_BRIDGE_URL || '',
    token: process.env.PI_BRIDGE_TOKEN || '',
    fetch,
  };
  const piReady = !!(pi.url && pi.token);
  const superagent = createSuperAgent(store.db, { now: options.now });
  const subagentDispatcher = createSubagentDispatcher({ ledger: superagent, adapters: options.subagentAdapters });
  const runtimes = ['DPH', 'Pi', 'Remote'].filter((runtime) =>
    typeof options.subagentAdapters?.[runtime]?.start === 'function' || (runtime === 'Pi' && piReady),
  );
  const defaultPi = piReady && typeof options.subagentAdapters?.Pi?.start !== 'function';
  const assistanceContext = createAssistanceContext(store.db, {
    now: options.now,
    serverProject: (owner, id) => projectFor(accounts.profile(owner), id, 'read'),
  });
  const limit = createRateLimit();
  const activePi = new Set();
  const limits = concurrencyLimits(
    options.piConcurrency ?? process.env.PI_MAX_CONCURRENT,
    options.piConcurrencyPerUser ?? process.env.PI_MAX_CONCURRENT_PER_USER,
  );
  const { bridge, streamBridge, principalFor, projectsFor, projectFor } = createPiBridge({
    projectLabels, pi, piReady, options,
  });
  const assistanceStore = createAssistanceStore({ store, now, conversationMetadata });
  const lifecycle = createAssistanceLifecycle({
    store, now, options, activePi, bridge, getTasks: () => tasks, chatFiles, accounts, conversationMetadata, sessionContext,
    ...assistanceStore,
  });
  const { branches, tasks, piSubagents, assertDedicatedTask, isDedicatedConversation, assertDedicatedConversation } =
    createCommunityPiTasks({
      store, options, accounts, conversationMetadata, runtimeBindings, titles, sessionContext,
      chatFiles, superagent, subagentDispatcher, piReady, activePi, limits, assistanceContext,
      bridge, streamBridge, projectFor, principalFor,
      isCleaning: lifecycle.isCleaning, recordHelperActivity: lifecycle.recordHelperActivity,
    });
  piSubagents.syncExisting();
  initializeAssistanceLifetimes(store.db, now);
  const assistance = createAssistance({
    store, limit, assistanceContext, accounts, tasks, conversationMetadata, piReady,
    ...assistanceStore, ...lifecycle,
  });
  lifecycle.start();
  const unifiedList = createUnifiedList({
    store, accounts, tasks, conversationMetadata, helperBusy: lifecycle.helperBusy, helperClosed: assistanceStore.helperClosed,
  });
  const routes = {
    superagent: {
      options, superagent, runtimes, defaultPi, limit, body, piSubagents,
      projectFor, runtimeBindings, branches, chatFiles, subagentDispatcher,
    },
    assistance: { body, ...assistance, helperLifetime: lifecycle.helperLifetime, helperParent: assistanceStore.helperParent },
    piTasks: {
      store, tasks, limit, body, isCleaning: lifecycle.isCleaning, bridge, assertDedicatedTask, assertDedicatedConversation,
      helperOperation: lifecycle.helperOperation, projectFor, accounts, conversationMetadata, activePi, sessionContext, principalFor,
    },
    projects: { store, bridge, principalFor, projectsFor, body, projectFor, limit, projectLabels, activePi, accounts },
    accounts: { store, body, limit, accounts, options },
    conversations: {
      store, accounts, tasks, conversationMetadata, branches, assertDedicatedConversation, body, projectFor,
      limit, helperOperation: lifecycle.helperOperation, chatFiles, activePi, sessionContext,
      assertHelperOpen: assistanceStore.assertHelperOpen, isCleaning: lifecycle.isCleaning, options,
      removeDedicatedHistory: lifecycle.removeDedicatedHistory,
    },
  };
  return {
    subagentTasks: superagent,
    syncSubagents: () => piSubagents.syncExisting(),
    stopSubagent: async (owner,id,revision) => {
      const task=superagent.get(owner,id);if(!task||task.revision!==revision)throw fail(409,'委派状态已更新。');
      return piSubagents.owns(owner,id) ? piSubagents.stop(owner,id,revision) : subagentDispatcher.stop(owner,id);
    },
    unified: {
      list: (actor) => unifiedList(actor.id),
      projects: projectsFor,
      visible: (owner, ref) =>
        assistanceContext.read(owner, { origin: ref.origin, id: ref.nativeId }),
      async removeDedicated(owner, id) {
        if (!isDedicatedConversation(owner, id)) return false;
        await lifecycle.removeDedicatedHistory(owner, id);
        return true;
      },
      assertHistoricalProject(owner, id) {
        const actor = accounts.profile(owner);
        // The server holds the administrator's transcript. Other users' Pi
        // project grants live on the retired bridge and cannot be revalidated here.
        if (actor?.role !== 'owner')
          throw fail(403, '无法在星屿核对旧 Pi 项目的当前访问授权。可在旧记录中核对后，手动将有权分享的文字带入 DPH。');
        options.unified?.()?.assertProjectSelectable?.(actor, { origin: 'server', projectId: id });
      },
    },
    async manageSchedule(ctx, input, callId, computerJob) {
      if (store.db.prepare('SELECT role FROM users WHERE id=?').get(ctx.owner)?.role !== 'owner')
        throw fail(403, '当前仅管理员可使用定时任务。');
      const task = ctx.origin === 'computer' ? computerJob : tasks.get(ctx.owner, ctx.task);
      if (
        !task ||
        task.id !== ctx.task ||
        task.conversationId !== ctx.conversation ||
        task.status !== 'running' ||
        task.assistance ||
        task.subagent
      )
        throw fail(403, '定时任务必须由当前运行中的主对话创建或管理。');
      const context = {
        ownerId: ctx.owner,
        conversationId: task.conversationId,
        projectId: task.projectId || null,
        access: task.access || 'read',
        thinkingLevel: task.thinkingLevel || 'off',
        target:
          ctx.origin === 'computer'
            ? { kind: 'computer', deviceId: task.deviceId, execute: !!task.execute }
            : { kind: 'server' },
      };
      return bridge('/schedules/manage', { context, data: cronAction(input, callId) }, 25000);
    },
    chatFiles,
    accounts,
    piReady,
    assist: assistance.assist,
    assistancePreferences: assistance.lifetimePreferences,
    close: () => {
      lifecycle.close();
      titles.close();
      tasks.close();
      superagent.close();
    },
    async before(req, url, json) {
      return beforeCommunity(req, url, json, { accounts, limit, options, body, token });
    },
    async after(req, url, json, actor, res) {
      return routeCommunity(req, url, json, actor, res, routes);
    },
  };
}

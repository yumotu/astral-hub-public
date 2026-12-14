import { Suspense, createElement as h, lazy } from 'react';
import { CircleStop, ShieldCheck } from 'lucide-react';
import { computerAuthorizationActive } from '../../../shared/computer-authorization.mjs';
import { executionStatusLabel } from '../../../shared/superagent-presentation.mjs';
import { DailyBrief } from '../PaHub';
import type { PaTurn } from '../pa-chat';
import { taskPending } from '../pi-tasks';
import { projectLabels } from '../project-finder';
import { active } from './delegation';
import { renderHistory } from './history';
import { itemKey, kinds } from './projection';
import type { Item } from './types';
import { actions, button, fallback, message, notice, SourcesNotice, timeOf } from './ui';
import type { Workspace } from './workspace';

const PaPlan = lazy(() => import('../PaPlan').then(({ PaPlan }) => ({ default: PaPlan })));

export function PaStream({ workspace }: { workspace: Workspace }) {
  const {
    available,
    owner,
    mode,
    view,
    props,
    hub,
    projection,
    delegation,
    composing,
    conversation,
    rooms,
    planning,
    updates,
    agenda,
    viewport,
    resources,
    follow,
    navigation,
    assistant,
    submissions,
    source,
    apiScope,
  } = workspace;
  const { scroll, stream, pinned, swipe } = viewport;
  const { engine } = planning;
  const { composer, work, busy, draft, files, missing, snapshot } = composing;
  const {
    choice,
    legacy,
    native,
    restoring,
    catalogueState,
    canSendToConversation,
    refreshCatalogue,
  } = rooms;
  const { openComplete, setSheet, showAgenda, recallTrigger } = navigation;
  const { readingScope } = resources;
  const { briefRoom, briefNode, setBriefRoom } = agenda;
  const { openSource, openTask, memory } = source;
  const { currentTurn } = conversation;
  const { piDelegation, reply } = assistant;
  const { authorize, checkReceipt, stopTask } = submissions;
  const { scopeSignal } = apiScope;
  const task = delegation.current;

  const openCurrent =
    !!task &&
    !!props.onOpenTask &&
    (task.origin === 'dph' || task.runtime === 'DPH' || !!task.conversationId);

  const taskStatus =
    task?.status === 'unknown' ? '执行结果待核对' : task && executionStatusLabel(task.status);
  const visibleTask =
    task &&
    (mode === 'delegate' ||
      active(task) ||
      task.status === 'unknown' ||
      delegation.selectedId === task.id);
  const contextCard = (item: Item) =>
    h(
      'button',
      {
        key: itemKey(item),
        type: 'button',
        className: 'pa-inline',
        'data-kind': item.kind,
        'aria-label': '打开原记录：' + item.title,
        onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
          openSource(item, event.currentTarget),
      },
      h('small', null, kinds[item.kind], ' · ', timeOf(item.occurredAt)),
      h('strong', null, item.title),
      h('span', null, item.reason),
    );

  const access = task?.authorizationRequest;
  const accessLabel =
    access &&
    !access.backgroundPlanId &&
    projectLabels(
      (snapshot?.computers ?? []).map((item) => ({
        id: item.deviceId + ':' + item.projectId,
        name: item.deviceName + ' · ' + item.projectName,
      })),
    ).get(access.deviceId + ':' + access.projectId);
  const taskCard =
    visibleTask &&
    h(
      'article',
      { id: 'pa-current-task', tabIndex: -1, className: 'pa-inline', 'aria-label': '委派任务' },
      h('small', { role: 'status' }, taskStatus),
      h('strong', null, task.title),
      task.attention && h('p', null, task.attention),
      task.authorizationRequest?.backgroundPlanId &&
        h('p', null, '这项申请仅限对应的周期计划。请在原管家中核对权限与时长。'),
      task.status === 'running' &&
        (piDelegation?.output || (reply?.id === task.id && reply.text)) &&
        h('p', null, piDelegation?.output || reply?.text),
      task.authorizationRequest &&
        !task.authorizationRequest.backgroundPlanId &&
        h(
          'p',
          null,
          task.authorizationRequest.reason,
          ' · ',
          task.authorizationRequest.access === 'edit' ? '允许编辑' : '只读',
          task.authorizationRequest.execute ? ' · 可执行命令' : '',
        ),
      access &&
        !access.backgroundPlanId &&
        h(
          'details',
          { className: 'pa-access-scope', key: access.deviceId + ':' + access.projectId },
          h('summary', null, accessLabel || '请核对设备和项目编号'),
          h('small', null, '设备编号 ', access.deviceId),
          h('small', null, '项目编号 ', access.projectId),
        ),
      actions(
        task.authorizationRequest?.backgroundPlanId && button('前往原管家核对', props.onLegacy),
        openCurrent && button('打开执行记录', () => openTask(task)),
        active(task) &&
          !!task.revision &&
          h(
            'button',
            {
              className: 'pa-task-stop',
              type: 'button',
              disabled: !!busy,
              onClick: () => stopTask(task),
            },
            h(CircleStop, { size: 16, 'aria-hidden': true }),
            '停止任务',
          ),
        task.authorizationRequest &&
          !task.authorizationRequest.backgroundPlanId &&
          h(
            'button',
            {
              className: 'pa-task-approve',
              type: 'button',
              disabled: !!busy,
              onClick: () => void authorize(task, '授权30分钟'),
            },
            h(ShieldCheck, { size: 16, 'aria-hidden': true }),
            '授权 30 分钟',
          ),
        !!task.revision &&
          computerAuthorizationActive(task, Date.now()) &&
          !task.authorization?.backgroundPlanId &&
          button('撤销授权', () => void authorize(task, '撤销授权'), { disabled: !!busy }),
      ),
    );

  return h(
    'div',
    {
      ...swipe,
      className: 'pa-stream',
      ref: scroll,
      tabIndex: 0,
      role: 'region',
      'aria-label': '对话',
      onScroll: follow.onScroll,
    },
    h(
      'div',
      { className: 'pa-stream-content', ref: stream },
      !available &&
        notice(
          owner ? '服务器尚未连接，草稿仍可编辑。' : '请登录账号后查看个人记录。',
          !owner && props.onNavigate
            ? button('登录', () => props.onNavigate?.('account'))
            : undefined,
        ),
      mode === 'conversation' &&
        ((restoring && catalogueState === 'loading' && notice('正在恢复对话…')) ||
          (restoring &&
            catalogueState === 'ready' &&
            (draft || files.length > 0 || missing > 0) &&
            notice('原对话不可用。已保留输入，请复制后切换对话。')) ||
          (catalogueState === 'error' &&
            notice('暂时无法读取会话列表。', button('重试', refreshCatalogue))) ||
          (choice &&
            !legacy &&
            !canSendToConversation &&
            notice('此会话使用其他执行器。', button('打开完整对话', openComplete)))),
      renderHistory(workspace),
      engine.current &&
        h(
          Suspense,
          { fallback: fallback() },
          h(PaPlan, {
            key: engine.current.id,
            engine,
            pinned,
            onOpen: openSource,
            onAgenda: showAgenda,
            onCalendar: (run) => setSheet({ run, room: readingScope }),
            onHide: () => {
              engine.hide();
              composer.current?.focus();
            },
            onAdjust: (minutes) =>
              void work('规划', async () => {
                await engine.begin('调整到' + minutes + '分钟', minutes, false, 'original');
              }),
            onPlan: (text, budget, model, anchor) =>
              void work('规划', async () => {
                const carry = engine.run?.receipt ? engine.run.id : engine.run?.carryFrom;
                await engine.begin(
                  text,
                  budget,
                  model,
                  false,
                  carry ? undefined : engine.run?.request.focus,
                  anchor,
                  carry,
                );
              }),
          }),
        ),
      briefRoom === readingScope &&
        h(
          'div',
          {
            className: 'pa-daily-details',
            tabIndex: -1,
            ref: briefNode,
          },
          button('关闭简报', () => {
            setBriefRoom(undefined);
            recallTrigger.current?.focus();
          }),
          !available && notice('连接后可查看今日简报。'),
          available && h(DailyBrief, { hub }),
          h(SourcesNotice, { sources: projection.home?.sources }),
          view === 'home' &&
            projection.error &&
            notice(projection.error, button('重试', projection.reload)),
          available &&
            !!projection.home?.cards.length &&
            message(
              'assistant',
              '今天的安排和待确认事项',
              h('div', { className: 'pa-messages' }, projection.home.cards.map(contextCard)),
            ),
        ),
      memory && message('assistant', '', contextCard(memory)),
      taskCard && message('assistant', '', taskCard),
      mode === 'delegate' &&
        delegation.error &&
        notice(delegation.error, button('刷新任务', delegation.refresh)),
      delegation.messages
        .filter((item) => mode === 'conversation' && item.state === 'unknown')
        .map((item) =>
          h(
            'div',
            { key: item.id, 'data-receipt': item.id, tabIndex: -1 },
            notice(
              '有委派结果待核对。',
              button('核对原回执', () => checkReceipt(item), { disabled: !!busy }),
            ),
          ),
        ),

      mode === 'conversation' &&
        native &&
        currentTurn &&
        taskPending(currentTurn) &&
        actions(
          button(
            '停止对话任务',
            () =>
              void work('停止', async () => {
                await updates.stop(currentTurn as PaTurn, scopeSignal.current?.signal);
              }),
            { disabled: !!busy || currentTurn.status === 'stopping' },
          ),
        ),
    ),
  );
}

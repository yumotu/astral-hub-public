import { Fragment, createElement as h, lazy } from 'react';
import { PaActivityPanel } from '../PaActivity';
import { PaTools, PaQuickSettings } from '../PaHeader';
import type { MaterialSearch } from '../pa-materials';
import type { SendChoice } from '../pa-send-settings';
import type { FindHit } from '../pa-transcript';
import { conversationKey, editDraft } from '../pa-unsent-drafts';
import { PaDialog } from './Dialog';
import { renderRecall } from './Recall';
import type { Workspace } from './workspace';

const PaContinue = lazy(() => import('../PaContinue'));
const PaConversations = lazy(() => import('../PaConversations'));
const PaFind = lazy(() => import('../PaFind'));
const PaResources = lazy(() => import('../PaResources'));
const PaPlanCalendar = lazy(() => import('../PaPlanCalendar'));
const PlanHistory = lazy(() =>
  import('../PaPlan').then(({ PlanHistory }) => ({ default: PlanHistory })),
);
const Preferences = lazy(() => import('../PaPreferences'));

export function PaSheets({ workspace }: { workspace: Workspace }) {
  const {
    props,
    settings,
    available,
    mode,
    drafts,
    activity,
    conversation,
    rooms,
    composing,
    planning,
    navigation,
    preferences,
    resources,
    records,
    reading,
    follow,
    paBox,
    delegation,
    apiScope,
    agenda,
    source,
    recallState,
    submissions,
  } = workspace;
  const { request, live } = apiScope;
  const {
    native,
    currentNative,
    catalogue,
    catalogueState,
    legacyOffline,
    selected,
    choice,
    refreshCatalogue,
    selectConversation,
  } = rooms;
  const { turns } = conversation;
  const {
    preferred,
    runtimes,
    computer,
    snapshot,
    busy,
    voice,
    files,
    setRuntime,
    setComputer,
    composer,
    draft,
    missing,
    setEditor,
    submitting,
  } = composing;
  const { readOnly } = submissions;
  const { engine, calendar, calendarActive, focusDrafts } = planning;
  const { sendChoice, thinking, updateDelivery } = preferences;
  const { readingScope, prefScope, excerptDraft } = resources;
  const {
    continuing,
    setContinuing,
    chooseRoom,
    sheet,
    setSheet,
    switchBlocked,
    resumeSearch,
    setResumeSearch,
    openComplete,
    resourceBack,
    openSheet,
    locateActivity,
    roomTitle,
    showAgenda,
  } = navigation;
  const { agendaDrafts, agendaStatus } = agenda;
  const { detail, closeDetail, sourceTrigger, openFollow } = source;
  const { changeView } = recallState;
  return h(
    Fragment,
    null,
    continuing &&
      readOnly &&
      h(PaDialog, {
        title: '在星屿继续',
        sheet: true,
        onClose: () => setContinuing(false),
        children: h(PaContinue, {
          turns: turns
            .filter((row) => !row.task || row.task.status === 'done')
            .map((row) => row.turn),
          draft,
          missing,
          reserved:
            !!drafts.pendingConversation ||
            drafts.entries.has(conversationKey('')) ||
            !!drafts.attachmentCounts?.has(conversationKey('')),
          start: (text: string) => {
            const key = conversationKey('');
            if (
              text &&
              (drafts.entries.has(key) ||
                drafts.pendingConversation ||
                drafts.attachmentCounts?.has(key))
            )
              return;
            setContinuing(false);
            chooseRoom('');
            if (text) {
              editDraft(drafts, key, text);
              setEditor({ key, text });
            }
            requestAnimationFrame(() => composer.current?.focus());
          },
        }),
      }),
    calendar &&
      calendarActive &&
      h(PaDialog, {
        title: '导出本轮日程',
        onClose: () => setSheet(undefined),
        children: h(PaPlanCalendar, {
          run: calendar.run,
          request,
          live,
          drafts: agendaDrafts,
          onClose: () => setSheet(undefined),
        }),
      }),
    sheet === 'conversations' &&
      h(PaDialog, {
        title: '会话',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(PaConversations, {
          conversations: catalogue,
          state: catalogueState,
          drafts,
          rows: paBox.rows,
          legacyOffline,
          selected: mode === 'conversation' ? selected : undefined,
          blocked: switchBlocked,
          choose: chooseRoom,
          refresh: refreshCatalogue,
        }),
      }),
    sheet === 'find' &&
      h(PaDialog, {
        title: '查找对话',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(PaFind, {
          conversation: mode === 'conversation' ? conversation : null,
          notes: delegation.messages,
          history: records,
          locate: (hit) => {
            setSheet(undefined);
            reading.locate(
              { target: mode === 'conversation' ? 'turn' : 'receipt', id: hit.id },
              hit,
            );
          },
        }),
      }),
    sheet === 'settings' &&
      h(PaDialog, {
        title: '设置',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(
          'div',
          { className: 'pa-preference-settings' },
          h('h3', null, '助手与记忆'),
          h(Preferences, {
            mode: sendChoice,
            thinking,
            selected,
            catalogue,
            catalogueState,
            executor: preferred,
            runtimes,
            computer,
            computers: snapshot?.computers ?? [],
            busy: !!busy || voice.status !== 'idle',
            attaching: !!files.length,
            onMode: (value: SendChoice) => updateDelivery(value, thinking),
            onThinking: (value: typeof thinking) => updateDelivery(sendChoice, value),
            onConversation: selectConversation,
            onExecutor: setRuntime,
            onComputer: setComputer,
            onComplete: choice && !native ? openComplete : undefined,
            onLegacy: props.onLegacy,
          }),
          h(PaQuickSettings, { connect: () => props.onOpenConnection?.() }),
        ),
      }),
    sheet === 'resources' &&
      h(PaDialog, {
        title: '对话资料',
        sheet: true,
        resources: true,
        backStep: resourceBack,
        onClose: () => {
          setResumeSearch(undefined);
          setSheet(undefined);
        },
        children: h(PaResources, {
          resume: resumeSearch?.room === readingScope ? resumeSearch.search : undefined,
          key: readingScope,
          ownerKey: native ? 'pa:' + prefScope : prefScope,
          conversation: mode === 'conversation' ? currentNative : undefined,
          turns:
            mode === 'conversation'
              ? turns.map(({ turn, task }) =>
                  task && task.status !== 'done' ? { ...turn, output: '' } : turn,
                )
              : [],
          more: records.hasOlder,
          loading: records.loading,
          failed: records.failed,
          onOlder: records.load,
          recover: records.recover,
          initialReady: !records.firstUnavailable,
          settings,
          request,
          available,
          receipt: engine.run?.receipt,
          onCheckReceipt: () => {
            if (engine.run?.receipt) void engine.refresh();
          },
          agendaCovered: !!detail,
          focusDrafts,
          excerptDraft,
          backStep: resourceBack,
          planBusy: !!busy || engine.busy || engine.run?.status === 'running',
          onPlan: async (goal, focus) => {
            if (!available || submitting.current || engine.busy) return false;
            return engine.begin(goal, undefined, false, false, focus);
          },
          onPreview: () => {
            setSheet(undefined);
            follow.toEnd(false);
          },
          onJump: (id: string, hit?: FindHit, search?: MaterialSearch) => {
            setSheet(undefined);
            setResumeSearch(undefined);
            reading.locate(
              { target: 'turn', id },
              hit,
              search && {
                label: search.group === 'files' ? '回到文件' : '回到查找结果',
                file: search.group === 'files' ? search : undefined,
                open: () => {
                  setResumeSearch({ room: readingScope, search });
                  setSheet('resources');
                },
              },
            );
          },
          onAgenda: (id?: string) => {
            sourceTrigger.current = null;
            openFollow({ tab: 'agenda', agendaItemId: id }, true);
          },
        }),
      }),
    sheet === 'activity' &&
      h(PaDialog, {
        title: '活动',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(
          'div',
          { className: 'pa-activity-content' },
          h(PaTools, {
            title: roomTitle,
            onOpen: openSheet,
            newDisabled: !!switchBlocked,
            agendaStatus,
            onNew: () => chooseRoom(''),
            onAgenda: () => showAgenda(),
            onRecall: () => {
              setSheet(undefined);
              changeView('chronicle');
            },
          }),
          available &&
            mode === 'conversation' &&
            h(PlanHistory, {
              engine,
              select: (id: string) => {
                setSheet(undefined);
                follow.toEnd(false);
                void engine.open(id);
              },
            }),
          h(PaActivityPanel, {
            activity,
            locate: locateActivity,
            delegated: mode === 'delegate',
            offline: !available,
            error: delegation.error,
            historyFailed: records.failed && records.firstUnavailable,
            readHistory: records.load,
            loading: available && ((!delegation.snapshot && !delegation.error) || records.loading),
            refresh: delegation.refresh,
          }),
        ),
      }),
    renderRecall(workspace),
    detail &&
      h(PaDialog, {
        title: detail.title,
        onClose: closeDetail,
        priority: 106,
        children: detail.body,
      }),
  );
}

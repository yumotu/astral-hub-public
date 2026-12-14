import {
  Fragment,
  createElement as h,
  lazy,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { AgendaDrafts } from '../agenda-draft';
import { verifyDelegation } from '../pa-agentcore';
import { MemoryRecord } from '../PersonalAgentPage';
import type { PaDrafts } from '../pa-unsent-drafts';
import type { FocusRadarSnapshot } from '../FocusRadarPage';
import type { DelegatedTask } from '../SuperAgentCaretaker';
import type { PiTurn } from '../types';
import { messageOf, type Scope } from './api';
import type { Delegation } from './delegation';
import type { WorkspaceSheet } from './planning';
import { validItem, type Projection } from './projection';
import type { Item, Mode, PaProps, Timeline, View } from './types';
import { actions, button, notice } from './ui';

const MemorySettings = lazy(() =>
  import('../MemorySettings').then((module) => ({ default: module.MemorySettings })),
);
const PersonalPanel = lazy(() =>
  import('../SuperAgentPersonalPanel').then((module) => ({
    default: module.SuperAgentPersonalPanel,
  })),
);
const Agenda = lazy(() =>
  import('../SuperAgentAgenda').then((module) => ({ default: module.SuperAgentAgenda })),
);
const Briefings = lazy(() =>
  import('../SuperAgentBriefings').then((module) => ({ default: module.SuperAgentBriefings })),
);
const Cycles = lazy(() =>
  import('../SuperAgentCycles').then((module) => ({ default: module.SuperAgentCycles })),
);

export function useSourceReader(available: boolean) {
  const [detail, setDetail] = useState<{ title: string; body: ReactNode } | null>(null);
  const [memory, setMemory] = useState<Item | null>(null);
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const sourceRead = useRef<AbortController | null>(null);
  const [sourceState, setSourceState] = useState<{
    item: Pick<Item, 'sourceRef'>;
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!available) setSourceState(null);
    return () => sourceRead.current?.abort();
  }, [available]);

  function cancelSource() {
    sourceRead.current?.abort();
    sourceRead.current = null;
    setSourceState(null);
  }

  return {
    detail,
    setDetail,
    memory,
    setMemory,
    sourceTrigger,
    sourceRead,
    sourceState,
    setSourceState,
    cancelSource,
  };
}

export function useSourceDestinations({
  props,
  apiScope,
  available,
  currentNative,
  latestTurn,
  isRunning,
  mode,
  setView,
  setSheet,
  recallTrigger,
  agendaDrafts,
  drafts,
  delegation,
  projection,
  reader,
}: {
  props: PaProps;
  apiScope: Scope;
  available: boolean;
  currentNative?: string;
  latestTurn?: PiTurn;
  isRunning: boolean;
  mode: Mode;
  setView: Dispatch<SetStateAction<View>>;
  setSheet: Dispatch<SetStateAction<WorkspaceSheet | undefined>>;
  recallTrigger: RefObject<HTMLButtonElement | null>;
  agendaDrafts: AgendaDrafts;
  drafts: PaDrafts;
  delegation: Delegation;
  projection: Projection;
  reader: ReturnType<typeof useSourceReader>;
}) {
  const { settings } = props;
  const { request, live } = apiScope;
  const {
    setDetail,
    setMemory,
    sourceTrigger,
    sourceRead,
    sourceState,
    setSourceState,
    cancelSource,
  } = reader;
  useEffect(() => {
    setMemory(null);
    if (!available || !latestTurn?.output || isRunning || mode !== 'conversation') return;
    const controller = new AbortController();
    void request<Timeline>(
      '/personal-agent/timeline?kind=memory&limit=1',
      undefined,
      'GET',
      controller.signal,
    )
      .then(({ items }) => {
        const item = items[0];
        // Account-level memory feedback carries its own source, without attributing it to this turn.
        if (
          !controller.signal.aborted &&
          validItem(item) &&
          Date.parse(item.occurredAt) >= Date.parse(latestTurn.createdAt)
        )
          setMemory(item);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [available, currentNative, latestTurn?.id, !!latestTurn?.output, isRunning, mode]);

  function closeDetail() {
    cancelSource();
    setDetail(null);
    sourceTrigger.current?.focus();
    sourceTrigger.current = null;
  }

  function openFollow(follow: NonNullable<PaProps['followRequest']>, fromMaterials = false) {
    if (!fromMaterials) setSheet(undefined);
    cancelSource();
    if (follow.tab === 'agenda') {
      setDetail({
        title: '日程与待办',
        body: h(Agenda, {
          key: follow.agendaItemId || 'agenda',
          settings,
          active: true,
          embedded: true,
          focusId: follow.agendaItemId,
          draftStore: agendaDrafts,
        }),
      });
    } else if (follow.tab === 'briefings') {
      const body = follow.legacyReport
        ? h(Briefings, { settings, active: true, reportId: follow.reportId })
        : h(Cycles, {
            settings,
            active: true,
            reportId: follow.reportId,
            onOpenTask: props.onOpenTask,
            onViewTask: (id: string) => {
              closeDetail();
              void readSource({ sourceRef: { type: 'task', id } });
            },
          });
      setDetail({ title: follow.legacyReport ? '简报' : '周期计划', body });
    } else {
      setDetail({
        title: '个人助理',
        body: h(PersonalPanel, {
          settings,
          tasks: delegation.tasks,
          request: follow,
          embedded: true,
          onOpenTask: props.onOpenTask,
          onOpenSource: props.onOpenSource,
        }),
      });
    }
  }

  useEffect(() => {
    if (available && props.followRequest) openFollow(props.followRequest);
  }, [props.followRequest, available]);

  function openTask(item: DelegatedTask) {
    if (item.origin === 'dph' || item.runtime === 'DPH') {
      props.onOpenTask?.(item.id, 'dph');
    } else if (item.conversationId) {
      props.onOpenTask?.(item.conversationId, item.origin);
    }
  }

  function openMemory(id: string, title: string) {
    cancelSource();
    setDetail({
      title,
      body: h(MemoryRecord, {
        key: id,
        id,
        drafts: (drafts.memories ??= new Map()),
        request,
        onUpdated: () => {
          setMemory((current) => (current?.sourceRef.id === id ? null : current));
          projection.reload();
        },
      }),
    });
  }

  // This target belongs to one Explore navigation in the current workspace.
  // Mark it consumed before opening, so reconnecting never reopens a dismissed dialog.
  const openedMemory = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = props.initialMemoryId;
    if (!available || !id || openedMemory.current === id || props.followRequest) return;
    openedMemory.current = id;
    sourceTrigger.current = recallTrigger.current;
    openMemory(id, '探索回忆');
  }, [available, props.initialMemoryId, props.followRequest]);

  async function readSource(item: Pick<Item, 'sourceRef'>) {
    const { type, id } = item.sourceRef;
    const controller = new AbortController();
    sourceRead.current?.abort();
    sourceRead.current = controller;
    setSourceState({ item });
    const { signal } = controller;
    try {
      if (type === 'task') {
        const result = await request<{ task: DelegatedTask | null }>(
          '/superagent/tasks/' + encodeURIComponent(id),
          undefined,
          'GET',
          signal,
        );
        if (signal.aborted || !live()) return;
        if (result.task?.id !== id) throw new Error('此任务已不可见。');
        delegation.receive(verifyDelegation(id, result.task));
        setView('home');
        window.setTimeout(() => {
          if (!signal.aborted && live()) document.getElementById('pa-current-task')?.focus();
        }, 0);
      } else {
        const result = await request<FocusRadarSnapshot>('/focus-radar', undefined, 'GET', signal);
        if (signal.aborted || !live()) return;
        const record = result.items.find((candidate) => candidate.id === id);
        if (!record) throw new Error('此雷达动态已不可见。');
        setDetail({
          title: record.title,
          body: h(
            Fragment,
            null,
            h('p', null, record.summary),
            record.target &&
              props.onOpenSource &&
              actions(button('查看来源', () => props.onOpenSource!(record))),
          ),
        });
      }
      setSourceState(null);
    } catch (cause) {
      if (!signal.aborted && live()) setSourceState({ item, error: messageOf(cause) });
    }
  }

  function openSource(item: Item, trigger: HTMLButtonElement) {
    if (!validItem(item) || !available) return;
    const id = item.sourceRef.id;
    cancelSource();
    sourceTrigger.current = trigger;
    switch (item.sourceRef.type) {
      case 'mail':
        props.onNavigate?.('mail');
        break;
      case 'explore':
      case 'learning':
        if (props.onOpenRecord && id) props.onOpenRecord(item.sourceRef.type, id);
        else props.onNavigate?.(item.sourceRef.type);
        break;
      case 'memory':
        openMemory(id, item.title);
        break;
      case 'agenda':
        openFollow({ tab: 'agenda', agendaItemId: id });
        break;
      case 'briefing':
        openFollow({ tab: 'briefings', reportId: id, legacyReport: true });
        break;
      case 'cycle':
        openFollow({ tab: 'briefings', reportId: id });
        break;
      case 'task':
      case 'radar':
        void readSource(item);
        break;
    }
  }

  const sourceFeedback =
    sourceState &&
    (sourceState.error
      ? notice(
          sourceState.error,
          button('重新打开原记录', () => void readSource(sourceState.item)),
        )
      : notice(sourceState.item.sourceRef.type === 'task' ? '正在读取任务…' : '正在读取关注雷达…'));

  function openMemorySettings() {
    cancelSource();
    setDetail({
      title: '管理记忆',
      body: h(MemorySettings, { settings }),
    });
  }

  return { closeDetail, openSource, openFollow, openTask, sourceFeedback, openMemorySettings };
}

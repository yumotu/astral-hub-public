import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AgendaDrafts } from '../agenda-draft';
import { activityState, conversationState, type PaActivity } from '../pa-agentcore';
import { useArchivedOutbox, usePaLive } from '../pa-chat-session';
import { usePaConversationHistory } from '../pa-conversation-history';
import type { ExcerptSelection } from '../pa-excerpts';
import { usePaFollow } from '../pa-follow';
import { mailJournal } from '../pa-hub';
import type { MaterialSearch } from '../pa-materials';
import { usePaReading } from '../pa-reading';
import { findRecall } from '../pa-recall';
import { sendSettings, saveSendSettings, type SendChoice } from '../pa-send-settings';
import { usePaSwipe } from '../pa-swipe';
import type { PaDrafts } from '../pa-unsent-drafts';
import type { PaSheet } from '../PaHeader';
import { useMessageOutbox } from '../message-outbox';
import { usePiTasks } from '../pi-tasks';
import { loadSession, serverIdentity } from '../session';
import { useAssistantActivity } from './activity';
import { useScope } from './api';
import { useCatalogue, useCatalogueLoading } from './catalogue';
import { useComposer } from './composer';
import { useDelegation } from './delegation';
import { useWorkspacePlanning, type WorkspaceSheet } from './planning';
import { useProjection } from './projection';
import { useSourceDestinations, useSourceReader } from './sources';
import { submissionActions } from './submissions';
import type { Kind, PaProps, View } from './types';

export function useWorkspace(props: PaProps) {
  const { settings, scope } = props;
  const apiScope = useScope(settings);
  const { request, live } = apiScope;
  const session = loadSession(settings);
  const owner = session?.token === settings.sessionToken ? session!.user.id : '';
  const available = !!owner && props.connected !== false;
  const [view, setView] = useState<View>('home');
  const [kind, setKind] = useState<Kind | ''>('');
  const [recallQuery, setRecallQuery] = useState<string | null>(null);
  const findTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view === 'home') setRecallQuery(null);
  }, [view]);
  const [drafts] = useState<PaDrafts>(() =>
    owner && props.unsentDrafts ? props.unsentDrafts : { entries: new Map() },
  );
  const [agendaDrafts] = useState(() => (drafts.agenda ??= new AgendaDrafts()));
  const agendaStatus = useSyncExternalStore(agendaDrafts.subscribe, agendaDrafts.status);
  const prefScope = JSON.stringify([scope, owner]);
  const [prefs] = useState(() => sendSettings(prefScope));
  const [sendChoice, setDelivery] = useState<SendChoice>(() =>
    drafts.resume ? 'delegate' : prefs.mode,
  );
  const mode = sendChoice === 'delegate' ? 'delegate' : 'conversation';
  const [thinking, setThinking] = useState(prefs.thinking);
  const [sheet, setSheet] = useState<WorkspaceSheet>();
  const resourceBack = useRef<null | (() => void)>(null);
  const [resumeSearch, setResumeSearch] = useState<{ room: string; search: MaterialSearch }>();
  const [briefRoom, setBriefRoom] = useState<string>();
  const briefNode = useRef<HTMLDivElement>(null);
  const [continuing, setContinuing] = useState(false);
  const rooms = useCatalogue(settings, scope, available, mode);
  const {
    selected,
    selectConversation,
    choice,
    native,
    legacy,
    currentNative,
    roomId,
    canSendToConversation,
    chats,
    catalogue,
    catalogueState,
    restoring,
  } = rooms;
  const mailResults = useSyncExternalStore(mailJournal.subscribe, mailJournal.snapshot);
  const sourceReader = useSourceReader(available);
  const { cancelSource, sourceTrigger, detail } = sourceReader;
  const recallTrigger = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const projection = useProjection(request, view, kind, available, recallQuery !== null);
  const delegation = useDelegation(scope, request, live, available);
  const { tasks: piTasks } = usePiTasks(settings, available);
  const paBox = useMessageOutbox(settings, owner || 'guest', 'pa');
  const records = usePaConversationHistory(
    roomId,
    request,
    scroll,
    pinned,
    native ? chats : undefined,
    paBox.manager.snapshot,
  );
  const updates = usePaLive(chats, native ? roomId : undefined, records.tasks, paBox.rows);
  const archive = useArchivedOutbox(
    serverIdentity(settings),
    owner,
    legacy ? roomId : undefined,
    request,
  );
  const outbox = paBox.manager;
  const rows = legacy ? archive.rows : paBox.rows;
  const conversation = useMemo(
    () =>
      native
        ? conversationState(currentNative, [], updates.feed, rows)
        : conversationState(currentNative, records.turns, piTasks, rows),
    [native, currentNative, records.turns, piTasks, updates.feed, rows],
  );
  const { turns, observed } = conversation;
  const activity = useMemo(
    () =>
      activityState(
        mode === 'conversation' ? conversation : null,
        delegation.tasks,
        delegation.messages,
      ),
    [conversation, mode, delegation.tasks, delegation.messages],
  );
  const task = delegation.current;
  const readingScope = JSON.stringify([mode, selected, currentNative]);
  // Selections may survive closing the sheet, never a change of reader or room.
  const excerptDraft = useMemo<{ current: ExcerptSelection }>(
    () => ({ current: new Map() }),
    [prefScope, readingScope],
  );
  useLayoutEffect(() => {
    setResumeSearch(undefined);
  }, [readingScope]);
  const planning = useWorkspacePlanning({
    request,
    prefScope,
    readingScope,
    available,
    mode,
    drafts,
    sheet,
    setSheet,
  });
  const { engine } = planning;
  const reading = usePaReading(readingScope, scroll, pinned, task?.id);
  const [marks] = useState(() => (drafts.reading ??= new Map()));
  const follow = usePaFollow({
    scope: readingScope,
    room: available && mode === 'conversation' && currentNative ? readingScope : undefined,
    records,
    entries: turns,
    pinned,
    viewport: scroll,
    content: stream,
    visiting: reading.visiting,
    marks,
  });
  const composing = useComposer({
    drafts,
    available,
    live,
    mode,
    view,
    delegation,
    selected,
    canSendToConversation,
    observed,
    rows,
    outboxRows: paBox.rows,
  });
  const { composer, voice, busy, draft, files, missing, setError } = composing;

  const assistant = useAssistantActivity({
    mode,
    view,
    task,
    piTasks,
    conversation,
    voice: voice.status,
    busy,
    engine,
    request,
    home: projection.home,
  });
  const { isRunning, visual } = assistant;
  useEffect(() => {
    if (native && observed.length) outbox.confirm(observed);
  }, [native, observed, outbox]);

  useCatalogueLoading(rooms, { available, request, live, mode, draft, files, missing });

  function locateActivity(item: PaActivity) {
    setSheet(undefined);
    if (item.target === 'delegation') delegation.selectTask(item.id);
    reading.locate(item);
  }

  function openSheet(next: PaSheet) {
    cancelSource();
    setResumeSearch(undefined);
    if (next === 'brief') {
      setSheet(undefined);
      setBriefRoom(readingScope);
      requestAnimationFrame(() => {
        briefNode.current?.focus({ preventScroll: true });
        briefNode.current?.scrollIntoView({ block: 'start' });
      });
    } else setSheet(next);
  }

  const switchBlocked = files.length
    ? '请先处理输入框中的附件，再切换会话。'
    : busy || voice.status !== 'idle'
      ? '请先结束当前输入操作。'
      : '';

  function chooseRoom(id: string) {
    if (
      switchBlocked ||
      (id && (catalogueState !== 'ready' || !catalogue.some((item) => item.id === id)))
    )
      return;
    setSheet(undefined);
    cancelSource();
    setError('');
    selectConversation(id);
    setDelivery('conversation');
    if (!id) composer.current?.focus();
  }

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (
        event.isComposing ||
        event.repeat ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        openSheet('find');
      } else if (event.key === 'Escape' && reading.visiting) {
        event.preventDefault();
        reading.restore();
      }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [reading.visiting]);

  const latestTurn = turns.at(-1)?.turn;
  const sources = useSourceDestinations({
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
    reader: sourceReader,
  });
  const { openFollow, openSource } = sources;
  function filterTimeline(next: Kind | '') {
    if (next === kind) return;
    cancelSource();
    setKind(next);
  }

  function changeView(next: typeof view) {
    cancelSource();
    setError('');
    setView(next);
    if (next === 'home') recallTrigger.current?.focus();
  }

  const status =
    visual === 'listening'
      ? '正在倾听'
      : engine.run?.status === 'running'
        ? '正在规划'
        : activity.needsAction
          ? activity.needsAction + ' 项待处理'
          : visual === 'speaking'
            ? '正在回复'
            : visual === 'proactive'
              ? '有关怀提醒'
              : activity.primary?.label === '等待回执'
                ? '正在发送'
                : activity.primary?.label || (visual === 'thinking' ? '正在处理' : '空闲');
  const submissions = submissionActions({
    settings,
    scope: apiScope,
    available,
    mode,
    drafts,
    state: composing,
    delegation,
    rooms,
    reading,
    follow,
    engine,
    preferences: { mode: sendChoice, thinking },
    conversation,
    records,
    outbox,
  });

  const hub = {
    request,
    settings,
    owner,
    mailResults,
    scope: JSON.stringify([scope, owner]),
    onNavigate: props.onNavigate,
    open: openSource,
  };
  const openComplete = () => {
    if (choice && props.onOpenTask) props.onOpenTask(choice.active.nativeId, choice.active.origin);
    else props.onAssistant();
  };
  const visibleItems = useMemo(
    () => findRecall(projection.timeline?.items ?? [], recallQuery ?? ''),
    [projection.timeline, recallQuery],
  );
  const swipe = usePaSwipe(
    view === 'home' && !sheet && !detail && voice.status === 'idle',
    false,
    () => openSheet('resources'),
  );
  const roomTitle =
    mode === 'delegate'
      ? '独立委派'
      : choice?.title ||
        (selected
          ? restoring && catalogueState === 'ready'
            ? '会话不可用'
            : '恢复对话中'
          : '新对话');
  function showAgenda(id?: string) {
    sourceTrigger.current = recallTrigger.current;
    openFollow({ tab: 'agenda', agendaItemId: id });
  }
  function updateDelivery(next: SendChoice, level: typeof thinking) {
    if (!saveSendSettings(prefScope, { mode: next, thinking: level })) {
      setError('本机未能保存偏好，本次选择仅在当前页面生效。');
    } else setError('');
    setDelivery(next);
    setThinking(level);
  }

  return {
    props,
    apiScope,
    settings,
    available,
    owner,
    mode,
    view,
    drafts,
    rooms,
    composing,
    planning,
    projection,
    delegation,
    source: { ...sources, detail, sourceTrigger, memory: sourceReader.memory },
    conversation,
    archive,
    paBox,
    updates,
    records,
    outbox,
    reading,
    follow,
    assistant,
    activity,
    submissions,
    hub,
    viewport: { scroll, stream, pinned, swipe },
    preferences: { sendChoice, thinking, updateDelivery },
    recallState: {
      kind,
      recallQuery,
      setRecallQuery,
      visibleItems,
      findTrigger,
      filterTimeline,
      changeView,
    },
    navigation: {
      sheet,
      setSheet,
      openSheet,
      chooseRoom,
      switchBlocked,
      openComplete,
      locateActivity,
      continuing,
      setContinuing,
      resourceBack,
      resumeSearch,
      setResumeSearch,
      roomTitle,
      showAgenda,
      recallTrigger,
      status,
    },
    agenda: { agendaDrafts, agendaStatus, briefRoom, setBriefRoom, briefNode },
    resources: { readingScope, prefScope, excerptDraft },
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;

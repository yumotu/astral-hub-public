import { useEffect, useMemo, useRef, useState } from 'react';
import { personalChats } from '../pa-chat';
import { personalEntry, type ChatEntry } from '../pa-chat-session';
import type { UnifiedConversation } from '../UnifiedConversations';
import type { HubKind } from '../pa-hub';
import type { Settings } from '../types';
import type { Mode, Request } from './types';

export function useCatalogue(settings: Settings, scope: string, available: boolean, mode: Mode) {
  const chats = useMemo(
    () => personalChats(settings),
    [settings.url, settings.sessionToken, settings.token, settings.model],
  );
  const [catalogue, setCatalogue] = useState<ChatEntry[]>([]);
  const [service, setService] = useState<'loading' | 'ready' | 'offline' | 'unconfigured'>(
    'loading',
  );
  const [legacyOffline, setLegacyOffline] = useState(false);
  const [catalogueState, setCatalogueState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogueRefresh, incrementCatalogue] = useState(0);
  const selectionKey = 'astral.pa.conversation:' + scope;
  const [selected, setSelected] = useState(() => {
    try {
      return localStorage.getItem(selectionKey) || '';
    } catch {
      return '';
    }
  });
  const [lookups, setLookups] = useState<
    { id: string; after: string; input: string; kind: HubKind }[]
  >([]);
  const addedConversations = useRef<ChatEntry[]>([]);
  const choice = catalogue.find((item) => item.id === selected);
  const legacy = choice?.active.origin === 'server' && choice.active.runtime.backend === 'pi';
  const native = choice?.active.runtime.backend === 'pa';
  const canSendToConversation = native;
  const currentNative = legacy || native ? choice?.active.nativeId : undefined;
  const roomId = available && mode === 'conversation' ? currentNative : undefined;
  const restoring = !!selected && !choice;
  function selectConversation(id: string, created = false) {
    if (!created && id !== selected) setLookups([]);
    setSelected(id);
    try {
      if (id) localStorage.setItem(selectionKey, id);
      else localStorage.removeItem(selectionKey);
    } catch {}
  }
  function addConversation(conversation: ChatEntry) {
    addedConversations.current.unshift(conversation);
    setCatalogue((old) => [conversation, ...old.filter((item) => item.id !== conversation.id)]);
    selectConversation(conversation.id, true);
  }

  function titleConversation(conversation: ChatEntry, input: string) {
    if (!conversation.title || conversation.title === '新对话') {
      const title = input.replace(/\s+/g, ' ').slice(0, 70);
      setCatalogue((old) =>
        old.map((item) => (item.id === conversation.id ? { ...item, title } : item)),
      );
    }
  }

  const refreshCatalogue = () => incrementCatalogue((value) => value + 1);
  return {
    chats,
    catalogue,
    setCatalogue,
    service,
    setService,
    legacyOffline,
    setLegacyOffline,
    catalogueState,
    setCatalogueState,
    catalogueRefresh,
    refreshCatalogue,
    addedConversations,
    selected,
    lookups,
    setLookups,
    choice,
    legacy,
    native,
    canSendToConversation,
    currentNative,
    roomId,
    restoring,
    selectConversation,
    addConversation,
    titleConversation,
  };
}

export type Catalogue = ReturnType<typeof useCatalogue>;

export function useCatalogueLoading(
  state: Catalogue,
  {
    available,
    request,
    live,
    mode,
    draft,
    files,
    missing,
  }: {
    available: boolean;
    request: Request;
    live: () => boolean;
    mode: Mode;
    draft: string;
    files: File[];
    missing: number;
  },
) {
  const {
    chats,
    catalogueRefresh,
    setCatalogueState,
    setCatalogue,
    setService,
    setLegacyOffline,
    addedConversations,
    restoring,
    catalogueState,
    selected,
    service,
    legacyOffline,
    selectConversation,
  } = state;
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    setCatalogueState('loading');
    const signal = controller.signal;
    const archive = request<{ conversations: UnifiedConversation[] }>(
      '/assistant/conversations?targets=deferred',
      undefined,
      'GET',
      signal,
    );
    const current = () => !signal.aborted && live();
    const update = (personal: boolean, entries: ChatEntry[]) => {
      setCatalogue((old) =>
        [
          ...entries,
          ...old.filter((item) => (item.active.runtime.backend === 'pa') !== personal),
        ].sort(
          (a, b) =>
            Number(b.active.runtime.backend === 'pa') - Number(a.active.runtime.backend === 'pa'),
        ),
      );
    };
    const loadPersonal = chats
      .list(signal)
      .then((result) => {
        if (!current()) return;
        const items = result.conversations.map(personalEntry);
        const loaded = new Set(items.map((item) => item.id));
        update(true, [
          ...addedConversations.current.filter((item) => !loaded.has(item.id)),
          ...items,
        ]);
        addedConversations.current = [];
        setService(result.configured ? 'ready' : 'unconfigured');
      })
      .catch(() => {
        if (current()) setService('offline');
      });
    const loadArchive = archive
      .then((result) => {
        if (!current()) return;
        update(
          false,
          result.conversations.filter((item) => !item.archivedAt && item.active),
        );
        setLegacyOffline(false);
      })
      .catch(() => {
        if (current()) setLegacyOffline(true);
      });
    void Promise.all([loadPersonal, loadArchive]).then(() => {
      if (current()) setCatalogueState('ready');
    });
    return () => controller.abort();
  }, [available, catalogueRefresh, chats]);
  // A failed catalogue fetch must not discard a saved destination or its draft.
  useEffect(() => {
    if (
      mode === 'conversation' &&
      restoring &&
      catalogueState === 'ready' &&
      !draft &&
      !files.length &&
      !missing &&
      (selected.startsWith('pa:')
        ? service === 'ready' || service === 'unconfigured'
        : !legacyOffline)
    )
      selectConversation('');
  }, [
    mode,
    restoring,
    catalogueState,
    draft,
    files.length,
    missing,
    selected,
    service,
    legacyOffline,
  ]);
}

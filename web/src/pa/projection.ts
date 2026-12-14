import { useEffect, useRef, useState } from 'react';
import { messageOf, statusCode } from './api';
import type { Home, Item, Kind, Request, Timeline, View } from './types';

export const timelineKinds = {
  attention: '待你确认',
  agenda: '日程',
  briefing: '简报',
  radar: '关注雷达',
  memory: '记忆',
  task: '任务',
  cycle: '周期',
} as const;
export const kinds = { ...timelineKinds, mail: '邮件', explore: '探索', learning: '学习' } as const;
const sourceTypes = new Set<string>(Object.keys(kinds).filter((kind) => kind !== 'attention'));

export const itemKey = ({ id, kind }: Item) => JSON.stringify([kind, id]);
export function validItem(item: Item) {
  return (
    !!item &&
    typeof item.id === 'string' &&
    Object.hasOwn(kinds, item.kind) &&
    typeof item.title === 'string' &&
    typeof item.reason === 'string' &&
    Number.isFinite(Date.parse(item.occurredAt)) &&
    !!item.sourceRef &&
    sourceTypes.has(item.sourceRef.type) &&
    typeof item.sourceRef.id === 'string' &&
    item.action?.type === `open-${item.sourceRef.type}`
  );
}

function mergeTimeline(page: Timeline, previous?: Timeline): Timeline {
  const byId = new Map<string, Item>();
  for (const item of [...(previous?.items ?? []), ...page.items]) {
    if (validItem(item) && !byId.has(itemKey(item))) byId.set(itemKey(item), item);
  }
  return { ...page, items: [...byId.values()], sources: { ...previous?.sources, ...page.sources } };
}

export function useProjection(
  request: Request,
  view: View,
  kind: Kind | '',
  available: boolean,
  searching: boolean,
) {
  const [home, setHome] = useState<Home | null>(null);
  const [feed, setFeed] = useState<{ kind: Kind | ''; value: Timeline; paged: boolean } | null>(
    null,
  );
  const [outdated, setOutdated] = useState(false);
  const [pageFailure, setPageFailure] = useState<{ message: string; before?: string } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const query = useRef<AbortController | null>(null);
  const timeline = feed?.kind === kind ? feed.value : null;

  async function load(before?: string) {
    if (!available || document.hidden || (before && query.current)) return;
    query.current?.abort();
    const controller = new AbortController();
    query.current = controller;
    setLoading(true);
    setError('');
    setPageFailure(null);
    try {
      if (view === 'home') {
        const result = await request<Home>(
          '/personal-agent/home',
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        setHome({ ...result, cards: result.cards.filter(validItem).slice(0, 3) });
      } else {
        const params = new URLSearchParams({ limit: '20' });
        if (kind) params.set('kind', kind);
        if (before) params.set('before', before);
        const page = await request<Timeline>(
          '/personal-agent/timeline?' + params,
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        if (before && page.asOf !== timeline?.asOf) {
          setPageFailure({ message: '时间线已变化，请刷新。' });
          return;
        }
        setFeed({
          kind,
          value: mergeTimeline(page, before ? (timeline ?? undefined) : undefined),
          paged: !!before,
        });
      }
    } catch (error) {
      if (controller.signal.aborted || (error as Error).name === 'AbortError') return;
      if (!before) setError(messageOf(error));
      else
        setPageFailure(
          statusCode(error) === 400
            ? { message: '此页游标已失效，请刷新时间线。' }
            : { message: messageOf(error), before },
        );
    } finally {
      if (query.current === controller) {
        query.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }

  useEffect(() => {
    setError('');
    setOutdated(false);
    setPageFailure(null);
    setLoading(false);
    if (view === 'home') setFeed(null);
    void load();
    return () => {
      query.current?.abort();
      query.current = null;
    };
  }, [view, kind, refresh, available]);
  // Passive updates must not replace the snapshot behind a search, page or retry.
  // Changing that protection must not cancel a request already in progress.
  const browsing = view === 'chronicle' && !!timeline;
  const preserve = searching || feed?.paged || !!pageFailure;
  useEffect(() => {
    const changed = () => {
      if (document.hidden) return;
      if (browsing && (preserve || query.current)) setOutdated(true);
      else setRefresh((value) => value + 1);
    };
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('astral:agenda-changed', changed);
    window.addEventListener('astral:task-report', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('astral:agenda-changed', changed);
      window.removeEventListener('astral:task-report', changed);
    };
  }, [browsing, preserve]);
  const reload = () => setRefresh((value) => value + 1);
  const next = timeline?.next;
  const cursor = pageFailure ? pageFailure.before : next;
  const loadMore = cursor ? () => void load(cursor) : null;
  return { home, timeline, loading, error, pageFailure, outdated, reload, loadMore };
}

export type Projection = ReturnType<typeof useProjection>;

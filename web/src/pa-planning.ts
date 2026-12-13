import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PaRequest, PaTimelineItem } from './PersonalAgentPage';
import { validReceipt, type PlanReceipt } from './pa-booking';
type Source = Exclude<PaTimelineItem['sourceRef']['type'], 'mail' | 'explore' | 'learning'>;
type Candidate = {
  id: string;
  kind: Source | 'focus';
  title: string;
  cost: number;
  reason: string;
  estimated: boolean;
  occurredAt?: string;
};
type Plan = {
  slots: (Candidate & { start: string; end: string })[];
  used: number;
  remaining: number;
  unexamined: number;
  elapsed: boolean;
  blocked: { id: string; title: string; start: string; end: string; estimated: boolean }[];
  allDay: { id: string; title: string }[];
  deferred: (Candidate & { why: string })[];
  unplaced: Candidate[];
};
export type FocusItem = { title: string; cost: number };
export type DateAnchor = { date: string; zone: string };
export type RequestBody = {
  id: string;
  goal: string;
  mode: 'local' | 'model';
  parentId?: string;
  carryFrom?: string;
  budget?: number;
  focus?: FocusItem[];
  anchor?: DateAnchor;
};
export type Run = RequestBody & {
  revision: number;
  status: 'running' | 'ready' | 'partial' | 'confirmed' | 'cancelled' | 'stale' | 'interrupted';
  zone: string;
  calendar?: { today: string; tomorrow: string; todayOpen: boolean; zone: string };
  staleReason?: 'started' | 'past' | 'zone' | 'ended';
  continuedBy?: string;
  bookedMinutes?: number;
  carryExpired?: boolean;
  stage: string;
  createdAt: number;
  model: string;
  request: { date: string; budget: number; start: number; end: number; focus?: FocusItem[] };
  sources: Partial<Record<Source, { state: 'pending' | 'failed' | 'ok'; reads: number }>>;
  plan?: Plan;
  comparison?: {
    added: Candidate[];
    removed: Candidate[];
    saved: number;
    kept: Candidate[];
    budget: number;
  };
  receipt?: PlanReceipt;
};
const base = '/personal-agent/runs';
const storageKey = (room: string) => 'astral.pa.plan.v1:' + room;
function remember(room: string, id: string | null) {
  try {
    if (id) sessionStorage.setItem(storageKey(room), id);
    else sessionStorage.removeItem(storageKey(room));
  } catch {
    /* An inaccessible browser store does not change server receipts. */
  }
}
const describe = (e: unknown) => (e instanceof Error ? e.message : '暂时无法读取方案。');
type History = { runs: Run[]; modelAvailable: boolean };
type Current = { room: string; id: string; run?: Run; busy?: string; error?: string };
type Change = 'confirm' | 'cancel' | 'retry';
export function usePlanning(
  request: PaRequest,
  room: string,
  available: boolean,
  attempts: Map<string, RequestBody>,
) {
  const api = useRef(request);
  api.current = request;
  const [state, setState] = useState<Current>();
  const [history, setHistory] = useState<History>();
  const [historyError, setHistoryError] = useState('');
  const [pendingList, setPendingList] = useState(false);
  const reading = useRef<AbortController | null>(null);
  const list = useRef<AbortController | null>(null);
  const current = state?.room === room ? state : undefined;
  const run = current?.run;
  const active = useRef(false);
  const writing = useRef(false);

  // Only the latest visible request can update this room. Never poll a stale
  // revision over confirmation, or repeat a write on foreground/resume.
  async function fetchRun(id: string, previous?: Run, action?: Change | RequestBody) {
    if (!active.current || !available || writing.current) return false;
    reading.current?.abort();
    const ctrl = new AbortController();
    reading.current = ctrl;
    writing.current = !!action;
    const create = typeof action === 'object';
    const suffix = typeof action === 'string' ? '/' + action : '';
    const data = create
      ? action
      : action
        ? {
            revision: previous?.revision,
            ...(action === 'confirm' ? { count: previous?.plan?.slots.length } : {}),
          }
        : undefined;
    const url = create ? base : base + '/' + encodeURIComponent(id) + suffix;
    const pending = { room, id, run: previous };
    if (action || previous?.status !== 'running')
      setState({ ...pending, busy: create ? '规划' : action || '刷新' });
    try {
      const { run: next } = await api.current<{ run: Run }>(
        url,
        data,
        action ? 'POST' : 'GET',
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return false;
      if (
        !next ||
        next.id !== id ||
        !Number.isSafeInteger(next.revision) ||
        (next.status === 'confirmed'
          ? !validReceipt(next.receipt, next.request.date)
          : !!next.receipt) ||
        (previous?.receipt &&
          JSON.stringify(next.receipt?.ids) !== JSON.stringify(previous.receipt.ids)) ||
        (previous && next.revision < previous.revision) ||
        (create &&
          action.parentId &&
          (next.parentId !== action.parentId || next.request.budget !== action.budget)) ||
        (action === 'confirm' &&
          (next.status !== 'confirmed' ||
            next.receipt?.ids.length !== previous?.plan?.slots.length))
      )
        throw new Error('回执与当前方案不符，请重新读取。');
      if (attempts.get(room)?.id === id) attempts.delete(room);
      remember(room, id);
      setState({ room, id, run: next });
      setHistory((old) => old && { ...old, runs: [next, ...old.runs.filter((r) => r.id !== id)] });
      if (next.status === 'confirmed' && previous?.status !== 'confirmed')
        window.dispatchEvent(new Event('astral:agenda-changed'));
      return true;
    } catch (e) {
      if (ctrl.signal.aborted) return false;
      const code = (e as { status?: number }).status;
      if (create && code && code >= 400 && code < 500) {
        attempts.delete(room);
        if ((action.anchor || action.parentId) && code === 409 && current?.run) {
          setState({ ...current, error: describe(e) });
          return false;
        }
        setState((old) => (old?.room === room && old.id === id ? current : old));
        throw e;
      }
      const error =
        action === 'confirm' && code !== 409
          ? '加入结果待核对，请读取回执，勿重复添加。'
          : describe(e);
      setState({ ...pending, error });
      return false;
    } finally {
      if (reading.current === ctrl) writing.current = false;
    }
  }
  async function loadList() {
    if (!active.current || !available) return;
    list.current?.abort();
    const ctrl = (list.current = new AbortController());
    setHistoryError('');
    setPendingList(true);
    try {
      const value = await api.current<History>(base, undefined, 'GET', ctrl.signal);
      if (!ctrl.signal.aborted) setHistory(value);
    } catch (e) {
      if (!ctrl.signal.aborted) setHistoryError(describe(e));
    } finally {
      if (!ctrl.signal.aborted) setPendingList(false);
    }
  }
  useLayoutEffect(() => {
    active.current = true;
    writing.current = false;
    setHistory(undefined);
    setHistoryError('');
    setPendingList(false);
    setState(undefined);
    let id = attempts.get(room)?.id;
    try {
      id ??= sessionStorage.getItem(storageKey(room)) ?? undefined;
    } catch {}
    if (id && available) void fetchRun(id);
    return () => {
      active.current = false;
      reading.current?.abort();
      list.current?.abort();
    };
  }, [room, available]);
  useEffect(() => {
    if (!available || !run || run.status !== 'running' || current?.busy || current?.error) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void fetchRun(run.id, run), 400);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [current, available]);
  useEffect(() => {
    if (!available || !run) return;
    if (
      !run.receipt &&
      (current?.busy || current?.error || !['ready', 'stale', 'partial'].includes(run.status))
    )
      return;
    const refresh = () => {
      if (!document.hidden) void fetchRun(run.id, run);
    };
    document.addEventListener('visibilitychange', refresh);
    if (run.receipt) window.addEventListener('astral:agenda-changed', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('astral:agenda-changed', refresh);
    };
  }, [current, available]);
  async function begin(
    text: string,
    budget?: number,
    model = false,
    compare: boolean | 'original' = false,
    focus?: FocusItem[],
    anchor?: DateAnchor,
    carryFrom?: string,
  ) {
    const previous = attempts.get(room);
    const mode = compare && run ? run.mode : model ? 'model' : 'local';
    const parentId =
      compare === 'original' ? (run?.parentId ?? run?.id) : compare ? run?.id : undefined;
    if (
      budget !== undefined &&
      ((compare && !parentId) || !Number.isInteger(budget) || budget < 5 || budget > 480)
    )
      throw new Error('请使用 5 到 480 分钟的整数时长。');
    const repeat =
      previous &&
      previous.goal === text &&
      previous.budget === budget &&
      previous.parentId === parentId &&
      previous.carryFrom === carryFrom &&
      JSON.stringify(previous.focus) === JSON.stringify(focus) &&
      previous.anchor?.date === anchor?.date &&
      previous.anchor?.zone === anchor?.zone &&
      previous.mode === mode;
    const input = repeat
      ? previous
      : ({
          id: crypto.randomUUID(),
          goal: text,
          mode,
          parentId,
          carryFrom,
          budget,
          focus,
          anchor,
        } as RequestBody);
    attempts.set(room, input);
    return fetchRun(input.id, undefined, input);
  }
  return {
    run,
    current,
    history,
    historyError,
    pendingList,
    loadList,
    begin,
    get busy() {
      return !!current?.busy;
    },
    open: (id: string) => fetchRun(id),
    refresh: () => current && fetchRun(current.id, run),
    change: (what: Change) => run && !current?.error && fetchRun(run.id, run, what),
    hide: () => {
      if (!writing.current) {
        reading.current?.abort();
        remember(room, null);
        setState(undefined);
      }
    },
  };
}
export type Planning = ReturnType<typeof usePlanning>;

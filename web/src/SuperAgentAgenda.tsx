import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Download, ListTodo, Plus, Search } from 'lucide-react';
import { displayNotes, focusMemo, focusMinutes, focusRange } from '../../shared/pa-focus-time.mjs';
import { agendaCalendarText, savedCalendarEvent } from './agenda-calendar-export';
import { AgendaFind } from './AgendaFind';
import { AgendaFocusMove, useFocusMove } from './AgendaFocusMove';
import { focusChanged } from '../../shared/pa-focus-overlap.mjs';
import { api } from './data';
import {
  agendaFields, agendaRowEdit, forgetAgenda, itemDraft, matchesDraft, mergeAgendaDraft, rememberAgenda, resumeAgenda,
  AgendaDrafts, type AgendaDraft,
} from './agenda-draft';
import { agendaCapacity, isAgendaCapacityError } from '../../shared/agenda-capacity.mjs';
import type { Settings } from './types';
import { agendaCalendarEvents, agendaCalendarSyncedWord } from '../../shared/agenda-calendar.mjs';
import type { AgendaCalendarPatch } from './agenda-calendar';
import { AgendaCalendarRow, AgendaCalendarSheets, type AgendaCalendarSheet } from './AgendaCalendarRow';
import { agendaCalendarSync, notifyAgendaCalendar, runAgendaCalendar, useAgendaCalendar } from './useAgendaCalendar';
import { AgendaReminderRow } from './AgendaReminderRow';
import { agendaReminderController, useAgendaReminder } from './useAgendaReminder';
import { nativeAppearance } from './native-appearance';
import './superagent-agenda.css';
import {superagentDemoData} from './superagent-demo';

export type AgendaItem = {
  id: string;
  kind: 'event' | 'todo';
  title: string;
  date: string | null;
  time: string | null;
  notes: string;
  done: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type View = 'calendar' | 'todos';
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const sortDate = (a: AgendaItem, b: AgendaItem) =>
  (a.date ?? '').localeCompare(b.date ?? '') || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title, 'zh-CN');
export function localAgendaDate(date = new Date()) {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
function monthBounds(month: string) {
  const [year, number] = month.split('-').map(Number);
  const first = new Date(month + '-01T00:00:00Z');
  const end = new Date(first);
  end.setUTCMonth(number, 0);
  const days = end.getUTCDate();
  return { first: month + '-01', last: month + '-' + days, offset: (first.getUTCDay() + 6) % 7, days, year, number };
}
function AgendaNotes({ draft, change, disabled, children }: {
  children?: ReactNode;
  draft: AgendaDraft; change: (next: AgendaDraft) => void; disabled: boolean;
}) {
  const previous = useRef(draft.time || draft.original?.time);
  const clock = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The title's autofocus alone can leave the range below the month grid.
    const form = clock.current?.closest('form');
    if (form?.contains(document.activeElement)) {
      form.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }, []);
  const source = draft.original && focusMemo(draft.original);
  const memo = source && focusMemo(draft);
  const range = focusRange(draft.time, focusMinutes(draft));
  // Reserve space for the full original prefix, so undo never truncates user text.
  const limit = memo && source ? 2000 - (source.withBody('x').length - 1) : 2000;
  return <>
    {range && <div className="sa-focus-clock" ref={clock}>
      <strong role="status"><Clock3 size={16} aria-hidden />{range}</strong>
      {(draft.time || previous.current) && <button type="button" className="sa-personal-action" disabled={disabled || !draft.date}
        onClick={() => {
          if (draft.time) previous.current = draft.time;
          change({ ...draft, time: draft.time ? '' : previous.current || '' });
        }}>{draft.time ? '撤去定时' : '恢复定时'}</button>}
    </div>}
    {children}
    <label>备注<textarea rows={2} maxLength={limit} value={memo?.body ?? draft.notes} disabled={disabled}
      onChange={event => change({ ...draft, notes: memo ? memo.withBody(event.target.value) : event.target.value })} /></label>
    {source?.oldEnd && memo && <div className="sa-focus-legacy">
      <p role="status">{memo.oldEnd ? '旧备注写着到 ' + memo.oldEnd + ' 结束，排期按专注时长计算。' : '保存后移除旧结束时间，保留手写备注。'}</p>
      <button type="button" className="sa-personal-action" disabled={disabled}
        onClick={() => change({ ...draft, notes: memo.oldEnd ? memo.withoutEnd : source.withBody(memo.body) })}>
        {memo.oldEnd ? '移除旧结束时间' : '撤销移除'}
      </button>
    </div>}
  </>;
}

function CalendarExport({ item }: { item: AgendaItem }) {
  const duration = item.time && focusMinutes(item);
  const [expanded, setExpanded] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef<symbol | null>(null);
  useLayoutEffect(() => () => { pending.current = null; }, []);

  async function download() {
    if (pending.current) return;
    const operation = Symbol();
    pending.current = operation;
    setMessage('正在生成日历文件…');
    try {
      const text = await agendaCalendarText(item, includeNotes);
      // Closing the editor or changing the item invalidates the pending download.
      if (pending.current !== operation) return;
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
      link.href = url;
      link.download = 'agenda.ics';
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      link.click();
      setMessage('已请求下载。请自行用日历打开文件。');
    } catch {
      if (pending.current === operation) setMessage('无法生成日历文件，请检查内容或换用支持下载的浏览器。');
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  return <div>
    <button type="button" className="sa-personal-action" aria-expanded={expanded}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40 }}
      onClick={() => {
        pending.current = null;
        setExpanded(!expanded);
        setIncludeNotes(false);
        setMessage('');
      }}><Download size={15} aria-hidden="true" />导出日历文件</button>
    {expanded && <div className="sa-agenda-review" role="group" aria-label="日历文件范围">
      <p>导出这条已保存日程的名称和日期{duration ? '，保留本地开始时间和 ' + duration + ' 分钟时长' : item.time ? '，保留本地开始时间，不设时长' : '，按全天处理'}。不会自动添加到日历。</p>
      {item.notes && <label className="sa-planning-check" style={{ minHeight: 36 }}>
        <input type="checkbox" checked={includeNotes} onChange={event => {
          pending.current = null;
          setIncludeNotes(event.target.checked);
          setMessage('');
        }} />包含备注
      </label>}
      <button type="button" className="sa-personal-action" onClick={() => void download()}>下载 .ics</button>
      {message && <p role="status">{message}</p>}
    </div>}
  </div>;
}

export function SuperAgentAgenda({ settings, active, demo = false, onDemoItems, focusId, embedded = false, draftStore }: {
  draftStore?: AgendaDrafts;
  settings: Settings; active: boolean; demo?: boolean; onDemoItems?: (items: AgendaItem[]) => void; focusId?: string; embedded?: boolean;
}) {
  const today = demo ? superagentDemoData.generatedAt.slice(0,10) : localAgendaDate();
  const [store] = useState(() => draftStore ?? new AgendaDrafts());
  const [saved] = useState(() => resumeAgenda(store, focusId));
  const [full, setFull] = useState(false);
  const parked = store.parked();
  const [day, setDay] = useState(saved?.day ?? today);
  const month = day.slice(0, 7);
  const bounds = monthBounds(month);
  const [view, setView] = useState<View>(saved?.view ?? 'calendar');
  const [finding, setFinding] = useState(false);
  useEffect(() => { setFinding(false); }, [active, focusId, settings.sessionToken, settings.url]);
  const [items, setItems] = useState<AgendaItem[]>(() => demo ? superagentDemoData.agenda as AgendaItem[] : []);
  const [draft, setDraft] = useState<AgendaDraft | null>(saved?.draft ?? null);
  const [review, setReview] = useState<{ message: string; latest?: AgendaItem } | undefined>(
    saved?.pending ? { message: '上次提交尚未核对，已保留原编号。请重新读取。' } : undefined,
  );
  const [discarding, setDiscarding] = useState(false);
  const uncertain = !!review && draft?.revision === 0;
  const reconciling = useRef<AbortController | null>(null);
  useEffect(() => () => reconciling.current?.abort(), []);
  const [archive, setArchive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useSyncExternalStore(store.subscribe, () => !!draft && store.isWriting(draft.id));
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(saved && !saved.pending ? '已恢复本次登录期间未保存的草稿。' : '');
  const [refresh, setRefresh] = useState(0);
  const focused = useRef<{ id: string; missing: boolean } | null>(null);
  const targetId = focusId ?? (saved?.draft.revision ? saved.draft.id : undefined);
  useLayoutEffect(() => {
    if (draft) rememberAgenda(store, { draft, day, view, pending: !!review || busy });
  }, [store, draft, day, view, review, busy]);
  const signedIn = demo || !!settings.sessionToken;
  const move = useFocusMove(settings, active && signedIn && !review ? draft : null, demo ? items : undefined);
  const timeInput = useRef<HTMLInputElement>(null);
  const [staleMove, setStaleMove] = useState<AgendaDraft | null>(null);
  // Mirroring into the phone calendar exists only in the signed-in Android app.
  const phoneCalendar = useAgendaCalendar();
  const calendar = demo || !settings.sessionToken || !phoneCalendar ? null : phoneCalendar;
  const phoneReminder = useAgendaReminder();
  const reminder = demo || !settings.sessionToken ? null : phoneReminder;
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderError, setReminderError] = useState('');
  const [calendarSheet, setCalendarSheet] = useState<AgendaCalendarSheet>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [calendarError, setCalendarError] = useState('');
  useEffect(() => { if (demo) onDemoItems?.(items); }, [demo, items, onDemoItems]);
  useEffect(() => {
    if (!active || demo || !signedIn) return;
    const controller = new AbortController();
    const { first, last } = monthBounds(month);
    setLoading(true);
    setError('');
    const focusPending = !!targetId && focused.current?.id !== targetId;
    const readDuringSave = focusPending && store.isWriting(targetId);
    const path = '/superagent/agenda' + (focusPending ? '' : '?' + new URLSearchParams({ from: first, to: last }));
    void api<{ items: AgendaItem[] }>(settings, path,
      undefined, 'GET', false, { fresh: true, signal: controller.signal })
      .then(({ items: next }) => {
        if (controller.signal.aborted) return;
        setItems(next);
        if (focusPending) {
          const item = next.find(value => value.id === targetId);
          focused.current = { id: targetId, missing: !item };
          if (saved?.draft.id === targetId) {
            if (readDuringSave) setReview({ message: '上次提交尚未核对，请在保存结束后重新读取。' });
            else if (saved.pending || !item || item.revision !== saved.draft.revision)
              reviewVersion(saved.draft, item);
          } else if (item) {
            setDay(item.date ?? today);
            setView(item.kind === 'todo' ? 'todos' : 'calendar');
            openDraft(itemDraft(item));
          } else {
            setDraft(null);
            setError('此事项已归档或暂时无法访问。');
          }
        }
      })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, demo, signedIn, month, settings, refresh, targetId, saved, today, store]);

  const displayed = items.filter(item => view === 'calendar' ? item.date === day :
    item.kind === 'todo' && (!item.date || item.date.slice(0, 7) === month)).sort(sortDate);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.date && item.date.startsWith(month) && !item.done) counts.set(item.date, (counts.get(item.date) ?? 0) + 1);
  }

  function moveMonth(by: number) {
    const next = new Date(bounds.first + 'T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + by);
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
    const first = next.toISOString().slice(0, 10);
    if (first.slice(0, 7) === today.slice(0, 7)) setDay(today);
    else setDay(first);
  }
  function openDraft(value: AgendaDraft | null) {
    setStaleMove(null);
    forgetAgenda(store, draft);
    setFull(false);
    setReview(undefined);
    setDiscarding(false);
    setArchive(false);
    setError('');
    setNotice('');
    setDraft(value);
  }
  function parkNewItem() {
    if (!draft || draft.revision || !full || busy) return;
    rememberAgenda(store, { draft, day, view, pending: false, parked: true });
    setDraft(null);
    setFull(false);
    setError('');
  }
  function resumeNewItem() {
    if (!parked || draft || busy) return;
    setDay(parked.day);
    setView(parked.view);
    openDraft({ ...parked.draft });
  }
  function reviewVersion(local: AgendaDraft, latest?: AgendaItem) {
    if (!matchesDraft(local, latest)) {
      setReview({ message: local.revision ? '原事项已归档或暂时无法访问。草稿已保留。'
        : '暂未查到原提交。可重试原请求，沿用同一编号。' });
      return;
    }
    setReview({ latest, message: local.revision
      ? '保留修改时，只有你编辑过的字段会沿用本机内容。请核对后再保存。'
      : '已找到相同编号的事项。请核对后采用服务器版本。' });
  }
  async function recheckDraft() {
    if (!draft || busy || loading || !signedIn || store.isWriting(draft.id)) return;
    const controller = new AbortController();
    reconciling.current = controller;
    setBusy(true);
    setDiscarding(false);
    try {
      // An edit on another client may have moved this item outside the visible month.
      const { items } = await api<{ items: AgendaItem[] }>(settings, '/superagent/agenda',
        undefined, 'GET', false, { fresh: true, signal: controller.signal });
      if (controller.signal.aborted) return;
      reviewVersion(draft, items.find(item => item.id === draft.id));
    } catch {
      if (!controller.signal.aborted) setReview({ message: '暂时无法核对。草稿和原编号已保留。' });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (reconciling.current === controller) reconciling.current = null;
    }
  }
  function resolveDraft(keepChanges: boolean) {
    const latest = review?.latest;
    if (!draft || !matchesDraft(draft, latest)) return;
    const next = keepChanges ? mergeAgendaDraft(draft, latest) : itemDraft(latest);
    setItems(current => [...current.filter(item => item.id !== latest.id), latest]);
    openDraft(next);
    if (latest.date) setDay(latest.date);
    setNotice(keepChanges ? '已保留本机修改，请核对后保存。' : '已采用服务器版本。');
  }
  function startDraft(kind: AgendaItem['kind']) {
    openDraft({ id: crypto.randomUUID(), kind, title: '', date: view === 'calendar' || kind === 'event' ? day : '', time: '', notes: '', revision: 0 });
  }
  async function change(make: () => Promise<AgendaItem | null>, message: string, remove = false) {
    if (busy || loading || !signedIn) return;
    if (!demo && !navigator.onLine) {
      setError('当前离线，尚未发送本次请求。请联网后重试。');
      return;
    }
    const finish = draft && store.beginWrite(draft.id);
    if (draft && !finish) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const item = await make();
      if (!item) return;
      if (draft && !matchesDraft(draft, item)) throw new Error('服务器回执与原事项不符。');
      if (draft && !draft.revision && item.revision > 1) {
        reviewVersion(draft, item);
        return;
      }
      // Close before clearing busy. Otherwise the last editable render can
      // put the just-confirmed draft back into the workspace.
      // A new drawer may already hold an older list. Leave a detached edit
      // pending there until a fresh read confirms this particular item.
      if (draft && (mounted.current || !draft.revision)) openDraft(null);
      setItems(current => {
        const remaining = current.filter(value => value.id !== item.id);
        return remove ? remaining : [...remaining, item];
      });
      setNotice(message);
      if (!demo) window.dispatchEvent(new Event('astral:agenda-changed'));
      // A change made here reaches the phone calendar right away, without asking again.
      if (agendaCalendarSync()?.getSnapshot().settings.enabled) void runAgendaCalendar();
      return item;
    } catch (cause) {
      const status = (cause as { status?: number } | null)?.status;
      const message = cause instanceof Error ? cause.message : '操作未完成，请重试。';
      if (move.target && status === 409 && (cause as {code?:string}).code === focusChanged.code) {
        setStaleMove(draft);
        move.recheck();
        timeInput.current?.scrollIntoView({block:'center'});
      } else if (draft && !draft.revision && isAgendaCapacityError(cause)) {
        setFull(true);
        setReview(undefined);
        setDiscarding(false);
      } else if (draft && !demo && (review || !status || status >= 500 || [404, 408, 409].includes(status))) {
        setFull(false);
        setArchive(false);
        setDiscarding(false);
        setReview({ message: draft.revision ? message + ' 草稿已保留，请重新读取原事项。'
          : '新增结果尚未确认。可重新读取或使用原编号重试。' });
      } else setError(message);
    } finally {
      finish?.();
      setBusy(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !move.ready || (review && (!uncertain || review.latest))) return;
    const { id, kind, revision } = draft;
    const fields = agendaFields(draft);
    if (!fields.title) { setError('请输入名称。'); return; }
    if (kind === 'event' && !fields.date) { setError('请选择日程日期。'); return; }
    const item = await change(async () => {
      if (demo) {
        const existing = items.find(value => value.id === id);
        const now = new Date().toISOString();
        return { ...fields, id, kind, revision: revision + 1, done: existing?.done ?? false, updatedAt: now, createdAt: existing?.createdAt ?? now };
      }
      const path = '/superagent/agenda';
      if (revision)
        return (await api<{ item: AgendaItem }>(settings, path + '/' + id, { ...fields, revision, ...move.fields }, 'PATCH')).item;
      const body = { ...fields, kind, id };
      try {
        return (await api<{ item: AgendaItem }>(settings, path, body, 'POST')).item;
      } catch (cause) {
        if ((cause as { status?: number })?.status !== 409 || isAgendaCapacityError(cause)) throw cause;
        const check = await api<{ receipt?: { id: string; status: string } }>(
          settings, path + '/creation-receipt', body, 'POST',
        ).catch(() => null);
        if (check?.receipt?.status !== 'archived' || check.receipt.id !== id) throw cause;
        openDraft(null);
        setNotice('原事项已归档，未重新创建。');
        setItems(current => current.filter(item => item.id !== id));
        return null;
      }
    }, revision ? '已保存修改。' : kind === 'event' ? '已添加到日历。' : '已添加待办。');
    if (item && view === 'calendar' && item.date) setDay(item.date);
  }
  function toggleDone(item: AgendaItem) {
    void change(async () => demo ? { ...item, done: !item.done, revision: item.revision + 1 } :
      (await api<{ item: AgendaItem }>(settings, '/superagent/agenda/' + item.id, { revision: item.revision, done: !item.done }, 'PATCH')).item,
    item.done ? '已恢复待办。' : '已完成待办。');
  }
  async function archiveItem() {
    if (!draft) return;
    await change(async () => {
      if (demo) return items.find(value => value.id === draft.id)!;
      return (await api<{ item: AgendaItem }>(settings, '/superagent/agenda/' + draft.id, { revision: draft.revision }, 'DELETE')).item;
    }, '已归档。', true);
  }
  const disabled = busy || writing || loading || !signedIn;
  // Cancelling a review dismisses its warning but does not verify the old list row.
  // A fresh read or an adopted receipt replaces that row with a new object.
  const [unconfirmedRows] = useState(() => new WeakSet<AgendaItem>());
  useLayoutEffect(() => {
    if (review && draft) {
      for (const row of items) if (row.id === draft.id) unconfirmedRows.add(row);
    }
  }, [draft, items, review, unconfirmedRows]);
  const exportItem = active && draft && !disabled && !review && !archive && !error
    ? savedCalendarEvent(draft, items) : undefined;
  const canFind = active && !disabled && !draft && (!targetId || focused.current?.id === targetId);
  function selectResult(item: AgendaItem, snapshot: AgendaItem[]) {
    if (!canFind) return;
    setFinding(false);
    setItems(snapshot);
    setDay(item.date ?? today);
    setView(item.kind === 'todo' ? 'todos' : 'calendar');
    editRow(item);
  }
  function editRow(item: AgendaItem) {
    const { draft: local, state } = agendaRowEdit(store, item);
    openDraft(local);
    if (state === 'pending') setReview({ message: '上次提交尚未核对，请重新读取原事项。' });
    else if (state === 'changed') reviewVersion(local, item);
    else if (state === 'restored') setNotice('已恢复本次登录期间未保存的草稿。');
  }
  async function reminderTask(action: () => Promise<unknown>) {
    setReminderBusy(true);
    setReminderError('');
    try { await action(); }
    catch (cause) { setReminderError(cause instanceof Error ? cause.message : '提醒操作未完成，请重试。'); }
    finally { setReminderBusy(false); }
  }
  const reportCalendar = (result: { notices: string[] } | null) => {
    if (result?.notices.length) notifyAgendaCalendar(result.notices.join('；'));
  };
  const phoneCalendarNow = () => {
    const value = agendaCalendarSync();
    if (!value) throw new Error('这台设备暂时无法使用手机日历。');
    return value;
  };
  async function calendarTask(make: () => Promise<void>) {
    setCalendarBusy(true);
    setCalendarError('');
    try { await make(); }
    catch (cause) { setCalendarError(cause instanceof Error ? cause.message : '操作未完成，请重试。'); }
    finally { setCalendarBusy(false); }
  }
  function calendarAction() {
    const sync = agendaCalendarSync();
    if (!sync || !calendar) return;
    setCalendarError('');
    // Starting: one permission request, then a calendar choice only when the phone has several.
    if (calendar.status === 'never') void calendarTask(async () => {
      if (!await sync.requestPermission()) return;
      if (sync.getSnapshot().calendars.length > 1) setCalendarSheet('picker');
      else reportCalendar(await sync.enable());
    });
    else if (calendar.status === 'denied') void sync.openAppSettings().catch(() => setCalendarError('无法打开系统设置。'));
    else if (calendar.status === 'failed') void runAgendaCalendar();
    else if (calendar.status === 'unsupported') setCalendarSheet('fallback');
    else setCalendarSheet('settings');
  }
  const chooseCalendar = (calendarId: string) => void calendarTask(async () => {
    const sync = phoneCalendarNow();
    if (calendarSheet !== 'picker') { reportCalendar(await sync.chooseCalendar(calendarId)); return; }
    reportCalendar(await sync.enable(calendarId));
    setCalendarSheet(null);
  });
  const patchCalendar = (change: AgendaCalendarPatch) => void calendarTask(async () => {
    const sync = phoneCalendarNow();
    await sync.configure(change);
    reportCalendar(await sync.sync());
  });
  const clearCalendar = () => void calendarTask(async () => {
    const sync = phoneCalendarNow();
    const removed = sync.getSnapshot().count;
    await sync.clearEvents();
    await sync.configure({ revision: sync.getSnapshot().settings.revision, enabled: false });
    await sync.sync();
    if (removed) notifyAgendaCalendar(`已从手机日历删除 ${removed} 项`);
  });
  const useFallback = () => void calendarTask(async () => {
    await phoneCalendarNow().setFallback(true);
    setCalendarSheet(null);
  });
  const restoreCalendar = () => void calendarTask(async () => reportCalendar(await phoneCalendarNow().setFallback(false)));
  const addViaCalendar = (item: AgendaItem) => void calendarTask(async () => {
    if (await phoneCalendarNow().addToCalendar(item)) notifyAgendaCalendar('已加入手机日历');
  });
  return <section className="sa-agenda" aria-label="个人日程和待办">
    <header className="sa-planning-heading"><div>{!embedded && <h3>日程与待办</h3>}<p>有日期的待办会同步出现在日历上。</p></div></header>
    {reminder && <AgendaReminderRow
      snapshot={reminderError ? { ...reminder, status: 'failed', error: reminderError } : reminder}
      busy={reminderBusy}
      onEnable={(enabled) => { const controller = agendaReminderController(); if (controller) void reminderTask(() => controller.setEnabled(enabled)); }}
      onPreview={(preview) => { const controller = agendaReminderController(); if (controller) void reminderTask(() => controller.setPreview(preview)); }}
      onSync={() => { const controller = agendaReminderController(); if (controller) void reminderTask(() => controller.refresh()); }}
      onNotificationSettings={() => void reminderTask(() => nativeAppearance.openNotificationSettings())}
      onExactSettings={() => { const controller = agendaReminderController(); if (controller) void reminderTask(() => controller.openExactSettings()); }}
      calendarReminder={!!calendar?.settings.enabled && calendar.settings.reminderMinutes !== null}
      onDisableCalendarReminder={() => void reminderTask(async () => {
        const sync = agendaCalendarSync();
        if (!sync) throw new Error('手机日历设置不可用。');
        await sync.configure({ revision: sync.getSnapshot().settings.revision, reminderMinutes: null });
        const result = await sync.sync();
        if (!result || result.status !== 'synced') throw new Error('日历设置已保存，但手机日历未能更新，请检查日历同步状态。');
      })}
    />}
    {calendar && <AgendaCalendarRow snapshot={calendar} timeWord={agendaCalendarSyncedWord(calendar.syncedAt)} busy={calendarBusy} onAction={calendarAction} />}
    {!signedIn && <p className="sa-planning-empty">请先登录账号，使用可跨设备同步的日程。</p>}
    {signedIn && <>
      {parked && !draft && <div className="sa-agenda-review" role="group" aria-label="暂存的新增事项">
        <p>草稿已暂存。归档其他事项后可继续填写。</p>
        <button type="button" className="sa-personal-action" disabled={disabled} onClick={resumeNewItem}>继续填写</button>
      </div>}
      <div className="sa-planning-tabs" role="group" aria-label="日程视图">
        <button type="button" aria-pressed={view === 'calendar'} disabled={!!draft && view !== 'calendar'} onClick={() => setView('calendar')}><CalendarDays size={15} />日历</button>
        <button type="button" aria-pressed={view === 'todos'} disabled={!!draft && view !== 'todos'} onClick={() => setView('todos')}><ListTodo size={15} />待办</button>
        <button type="button" className="sa-agenda-search" aria-label="跨月查找" aria-haspopup="dialog" disabled={!canFind}
          onClick={() => setFinding(true)}><Search size={15} />查找</button>
      </div>
      {finding && canFind && <AgendaFind settings={settings} today={today} demoItems={demo ? items : undefined}
        onSelect={selectResult} onClose={() => setFinding(false)} />}
      <div className="sa-planning-toolbar">
        <button type="button" className="sa-personal-action" aria-label="上个月" disabled={busy || !!draft} onClick={() => moveMonth(-1)}><ChevronLeft size={16} /></button>
        <strong>{bounds.year} 年 {bounds.number} 月</strong>
        <button type="button" className="sa-personal-action" aria-label="下个月" disabled={busy || !!draft} onClick={() => moveMonth(1)}><ChevronRight size={16} /></button>
        <button type="button" className="sa-personal-action" disabled={busy || !!draft} onClick={() => setDay(today)}>今天</button>
      </div>
      {view === 'calendar' && <div className="sa-calendar-grid" role="group" aria-label="月历">
        {weekdays.map(value => <span key={value} className="sa-calendar-weekday">{value}</span>)}
        {Array.from({ length: bounds.offset }, (_, index) => <span key={'blank-' + index} aria-hidden="true" />)}
        {Array.from({ length: bounds.days }, (_, index) => {
          const date = month + '-' + String(index + 1).padStart(2, '0');
          const count = counts.get(date) || 0;
          return <button type="button" className="sa-calendar-day" key={date} onClick={() => setDay(date)} disabled={busy || !!draft}
            aria-pressed={date === day} aria-current={date === today ? 'date' : undefined}
            aria-label={date + (count ? `，${count} 项` : '')}>
            <span>{index + 1}</span>{count > 0 && <small aria-hidden="true">{count > 9 ? '9+' : count}</small>}
          </button>;
        })}
      </div>}
      <div className="sa-agenda-items-heading">
        <strong>{view === 'calendar' ? day.slice(5).replace('-', ' 月 ') + ' 日' : '本月及未安排'}</strong>
        {view === 'calendar' && <button type="button" className="sa-personal-action" aria-label="新增日程" onClick={() => startDraft('event')} disabled={disabled || !!draft || !!parked}><Plus size={14} />日程</button>}
        <button type="button" className="sa-personal-action" aria-label="新增待办" onClick={() => startDraft('todo')} disabled={disabled || !!draft || !!parked}><Plus size={14} />待办</button>
      </div>
      {draft && <form className="sa-planning-form" aria-label={draft.revision ? '编辑事项' : '新增事项'} onSubmit={save}>
        <h4>{draft.revision ? '编辑' : '新增'}{draft.kind === 'event' ? '日程' : '待办'}</h4>
        <label>名称<input autoFocus required maxLength={160} value={draft.title} disabled={busy || uncertain} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <div className="sa-planning-pair">
          <label>日期<input type="date" min="0001-01-01" max="9999-12-31" required={draft.kind === 'event'} value={draft.date} disabled={busy || uncertain} onChange={event => {
            const date = event.target.value;
            setDraft({ ...draft, date, time: date ? draft.time : '' });
          }} /></label>
          <label>时间<input ref={timeInput} type="time" value={draft.time} disabled={busy || uncertain || !draft.date} onChange={event => setDraft({ ...draft, time: event.target.value })} /></label>
        </div>
        <AgendaNotes key={draft.id + ':' + draft.revision} draft={draft} change={setDraft} disabled={busy || uncertain}>
          {move.target && <>
            {staleMove === draft && <p role="alert" className="sa-move-note">{focusChanged.error}草稿已保留。</p>}
            <AgendaFocusMove move={move} disabled={disabled} fill={time => {
              setDraft({ ...draft, time });
              timeInput.current?.focus();
            }} />
          </>}
        </AgendaNotes>
        {full && <div className="sa-agenda-review">
          <p role="status">{agendaCapacity.error}暂存草稿后，可先归档一条再继续。</p>
          <button type="button" className="sa-personal-action" disabled={disabled} onClick={parkNewItem}>暂存并整理</button>
        </div>}
        {review && <div className="sa-agenda-review" aria-label="核对日程" role="group">
          <p role="status">{writing ? '上次提交还在处理中，请稍后重新读取。' : review.message}</p>
          {review.latest && <>
            <strong>服务器版本 · {review.latest.title}</strong>
            <span>{review.latest.date || '未排期'} {review.latest.time}</span>
            {review.latest.notes && <p>{displayNotes(review.latest)}</p>}
          </>}
          <div className="sa-planning-actions">
            {review.latest && <>
              {!!draft.revision && <button type="button" className="sa-personal-action" disabled={disabled}
                onClick={() => resolveDraft(true)}>保留我的修改</button>}
              <button type="button" className="sa-personal-action" disabled={disabled}
                onClick={() => resolveDraft(false)}>采用服务器版本</button>
            </>}
            <button type="button" className="sa-personal-action" disabled={disabled} onClick={() => void recheckDraft()}>重新读取</button>
          </div>
          {discarding && <p>原请求可能已写入。放弃核对后，请先检查日程再新建。</p>}
        </div>}
        <div className="sa-planning-actions">
          {(!review || (uncertain && !review.latest)) &&
            <button type="submit" className="sa-personal-action primary" disabled={disabled || !move.ready}>{uncertain ? '重试原请求' : '保存'}</button>}
          <button type="button" className="sa-personal-action" disabled={busy || writing} onClick={() => {
            if (uncertain && !discarding) setDiscarding(true);
            else openDraft(null);
          }}>{uncertain ? discarding ? '确认放弃核对' : '放弃核对' : '取消'}</button>
          {!!draft.revision && !review && <button type="button" className="sa-personal-action sa-planning-archive" disabled={disabled} onClick={() => archive ? void archiveItem() : setArchive(true)}>{archive ? '确认归档' : '归档'}</button>}
        </div>
        {exportItem && (unconfirmedRows.has(exportItem)
          ? <p className="sa-planning-notice">这条日程的保存结果尚未确认。请重新打开日程并核对后再导出。</p>
          : <CalendarExport key={exportItem.id + ':' + exportItem.revision} item={exportItem} />)}
      </form>}
      {loading && <p className="sa-planning-empty" role="status">正在读取日程…</p>}
      {!loading && !displayed.length && !error && <p className="sa-planning-empty">{view === 'calendar' ? '当天暂无安排。' : '暂无待办。'}</p>}
      {!loading && displayed.length > 0 && <ul className="sa-agenda-items">
        {displayed.map(item => <li key={item.id} className={item.done ? 'is-done' : ''}>
          {item.kind === 'todo' && <button type="button" className="sa-agenda-check" aria-pressed={item.done}
            aria-label={(item.done ? '恢复待办 ' : '完成待办 ') + item.title} onClick={() => toggleDone(item)} disabled={disabled || !!draft}>{item.done && <Check size={13} />}</button>}
          <div>
            <strong>{item.title}</strong>
            <small>{item.kind === 'event' ? '日程' : item.done ? '已完成' : item.date && item.date < today ? '已逾期' : '待办'} · {view === 'todos' && item.date ? item.date + ' ' : ''}{focusRange(item.time, focusMinutes(item)) || item.time || (item.date ? '未指定时间' : '未排期')}</small>
            {item.notes && <p>{focusMemo(item)?.body ?? item.notes}</p>}
            {calendar?.status === 'fallback' && agendaCalendarEvents([item], calendar.settings, new Date()).has(item.id) &&
              <button type="button" className="sa-personal-action sa-calendar-add" disabled={disabled || !!draft || calendarBusy || calendar.manual.includes(item.id)}
                onClick={() => addViaCalendar(item)}>{calendar.manual.includes(item.id) ? '已在手机日历' : '加到日历'}</button>}
          </div>
          <button type="button" className="sa-personal-action" disabled={disabled || !!draft} aria-label={'编辑 ' + item.title} onClick={() => editRow(item)}>编辑</button>
        </li>)}
      </ul>}
      {error && <div className="sa-planning-error" role="alert">
        <span>{error}</span>
        {!draft && <button type="button" className="sa-personal-action" disabled={busy} onClick={() => {
          // A receipt may now point to a different month. Only retry a failed
          // lookup on explicit request, never when browsing another month.
          if (focused.current?.missing) focused.current = null;
          setRefresh(current => current + 1);
        }}>重新读取</button>}
      </div>}
      {notice && <p className="sa-planning-notice" role="status">{notice}</p>}
    </>}
    {calendar && calendarSheet && <AgendaCalendarSheets sheet={calendarSheet} snapshot={calendar} busy={calendarBusy} error={calendarError}
      close={() => { setCalendarSheet(null); setCalendarError(''); }}
      chooseCalendar={chooseCalendar} patch={patchCalendar} clear={clearCalendar} useFallback={useFallback} restore={restoreCalendar} />}
  </section>;
}

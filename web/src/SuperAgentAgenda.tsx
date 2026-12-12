import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, ListTodo, Plus } from 'lucide-react';
import { api } from './data';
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
type AgendaDraft = Pick<AgendaItem, 'id' | 'kind' | 'title' | 'notes' | 'revision'> & { date: string; time: string };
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
function itemDraft(item: AgendaItem): AgendaDraft {
  return { ...item, date: item.date ?? '', time: item.time ?? '' };
}

export function SuperAgentAgenda({ settings, active, demo = false, onDemoItems, focusId, embedded = false }: {
  settings: Settings; active: boolean; demo?: boolean; onDemoItems?: (items: AgendaItem[]) => void; focusId?: string; embedded?: boolean;
}) {
  const today = demo ? superagentDemoData.generatedAt.slice(0,10) : localAgendaDate();
  const [day, setDay] = useState(today);
  const month = day.slice(0, 7);
  const bounds = monthBounds(month);
  const [view, setView] = useState<View>('calendar');
  const [items, setItems] = useState<AgendaItem[]>(() => demo ? superagentDemoData.agenda as AgendaItem[] : []);
  const [draft, setDraft] = useState<AgendaDraft | null>(null);
  const [archive, setArchive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const focused = useRef<{ id: string; missing: boolean } | null>(null);
  const signedIn = demo || !!settings.sessionToken;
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
    const focusPending = !!focusId && focused.current?.id !== focusId;
    const path = '/superagent/agenda' + (focusPending ? '' : '?' + new URLSearchParams({ from: first, to: last }));
    void api<{ items: AgendaItem[] }>(settings, path,
      undefined, 'GET', false, { fresh: true, signal: controller.signal })
      .then(({ items: next }) => {
        if (controller.signal.aborted) return;
        setItems(next);
        if (focusPending) {
          const item = next.find(value => value.id === focusId);
          focused.current = { id: focusId, missing: !item };
          if (item) {
            setDay(item.date ?? today);
            setView(item.kind === 'todo' ? 'todos' : 'calendar');
            setDraft(itemDraft(item));
            setArchive(false);
          } else {
            setDraft(null);
            setError('此事项已归档或暂时无法访问。');
          }
        }
      })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, demo, signedIn, month, settings, refresh, focusId, today]);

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
  function startDraft(kind: AgendaItem['kind']) {
    setArchive(false);
    setError('');
    setNotice('');
    setDraft({ id: crypto.randomUUID(), kind, title: '', date: view === 'calendar' || kind === 'event' ? day : '', time: '', notes: '', revision: 0 });
  }
  async function change(make: () => Promise<AgendaItem>, message: string, remove = false) {
    if (busy || loading || !signedIn) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const item = await make();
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
      setError(cause instanceof Error ? cause.message : '操作未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const { id, kind, revision } = draft;
    const fields = { title: draft.title.trim(), date: draft.date || null, time: draft.date && draft.time || null, notes: draft.notes.trim() };
    if (!fields.title) { setError('请输入名称。'); return; }
    if (kind === 'event' && !fields.date) { setError('请选择日程日期。'); return; }
    const item = await change(async () => {
      if (demo) {
        const existing = items.find(value => value.id === id);
        const now = new Date().toISOString();
        return { ...fields, id, kind, revision: revision + 1, done: existing?.done ?? false, updatedAt: now, createdAt: existing?.createdAt ?? now };
      }
      const path = '/superagent/agenda' + (revision ? '/' + id : '');
      return (await api<{ item: AgendaItem }>(settings, path, revision ? { ...fields, revision } : { ...fields, kind, id }, revision ? 'PATCH' : 'POST')).item;
    }, revision ? '已保存修改。' : kind === 'event' ? '已添加到日历。' : '已添加待办。');
    if (item) {
      setDraft(null);
      if (view === 'calendar' && item.date) setDay(item.date);
    }
  }
  function toggleDone(item: AgendaItem) {
    void change(async () => demo ? { ...item, done: !item.done, revision: item.revision + 1 } :
      (await api<{ item: AgendaItem }>(settings, '/superagent/agenda/' + item.id, { revision: item.revision, done: !item.done }, 'PATCH')).item,
    item.done ? '已恢复待办。' : '已完成待办。');
  }
  async function archiveItem() {
    if (!draft) return;
    const item = await change(async () => {
      if (demo) return items.find(value => value.id === draft.id)!;
      return (await api<{ item: AgendaItem }>(settings, '/superagent/agenda/' + draft.id, { revision: draft.revision }, 'DELETE')).item;
    }, '已归档。', true);
    if (item) { setDraft(null); setArchive(false); }
  }
  const disabled = busy || loading || !signedIn;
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
      <div className="sa-planning-tabs" role="group" aria-label="日程视图">
        <button type="button" aria-pressed={view === 'calendar'} onClick={() => { setView('calendar'); setDraft(null); }}><CalendarDays size={15} />日历</button>
        <button type="button" aria-pressed={view === 'todos'} onClick={() => { setView('todos'); setDraft(null); }}><ListTodo size={15} />待办</button>
      </div>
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
        {view === 'calendar' && <button type="button" className="sa-personal-action" aria-label="新增日程" onClick={() => startDraft('event')} disabled={disabled || !!draft}><Plus size={14} />日程</button>}
        <button type="button" className="sa-personal-action" aria-label="新增待办" onClick={() => startDraft('todo')} disabled={disabled || !!draft}><Plus size={14} />待办</button>
      </div>
      {draft && <form className="sa-planning-form" aria-label={draft.revision ? '编辑事项' : '新增事项'} onSubmit={save}>
        <h4>{draft.revision ? '编辑' : '新增'}{draft.kind === 'event' ? '日程' : '待办'}</h4>
        <label>名称<input autoFocus required maxLength={160} value={draft.title} disabled={busy} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <div className="sa-planning-pair">
          <label>日期<input type="date" min="0001-01-01" max="9999-12-31" required={draft.kind === 'event'} value={draft.date} disabled={busy} onChange={event => {
            const date = event.target.value;
            setDraft({ ...draft, date, time: date ? draft.time : '' });
          }} /></label>
          <label>时间<input type="time" value={draft.time} disabled={busy || !draft.date} onChange={event => setDraft({ ...draft, time: event.target.value })} /></label>
        </div>
        <label>备注<textarea rows={2} maxLength={2000} value={draft.notes} disabled={busy} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
        <div className="sa-planning-actions">
          <button type="submit" className="sa-personal-action primary" disabled={disabled}>保存</button>
          <button type="button" className="sa-personal-action" disabled={busy} onClick={() => setDraft(null)}>取消</button>
          {!!draft.revision && <button type="button" className="sa-personal-action sa-planning-archive" disabled={disabled} onClick={() => archive ? void archiveItem() : setArchive(true)}>{archive ? '确认归档' : '归档'}</button>}
        </div>
      </form>}
      {loading && <p className="sa-planning-empty" role="status">正在读取日程…</p>}
      {!loading && !displayed.length && !error && <p className="sa-planning-empty">{view === 'calendar' ? '当天暂无安排。' : '暂无待办。'}</p>}
      {!loading && displayed.length > 0 && <ul className="sa-agenda-items">
        {displayed.map(item => <li key={item.id} className={item.done ? 'is-done' : ''}>
          {item.kind === 'todo' && <button type="button" className="sa-agenda-check" aria-pressed={item.done}
            aria-label={(item.done ? '恢复待办 ' : '完成待办 ') + item.title} onClick={() => toggleDone(item)} disabled={disabled || !!draft}>{item.done && <Check size={13} />}</button>}
          <div>
            <strong>{item.title}</strong>
            <small>{item.kind === 'event' ? '日程' : item.done ? '已完成' : item.date && item.date < today ? '已逾期' : '待办'} · {view === 'todos' && item.date ? item.date + ' ' : ''}{item.time || (item.date ? '未指定时间' : '未排期')}</small>
            {item.notes && <p>{item.notes}</p>}
            {calendar?.status === 'fallback' && agendaCalendarEvents([item], calendar.settings, new Date()).has(item.id) &&
              <button type="button" className="sa-personal-action sa-calendar-add" disabled={disabled || !!draft || calendarBusy || calendar.manual.includes(item.id)}
                onClick={() => addViaCalendar(item)}>{calendar.manual.includes(item.id) ? '已在手机日历' : '加到日历'}</button>}
          </div>
          <button type="button" className="sa-personal-action" disabled={disabled || !!draft} aria-label={'编辑 ' + item.title} onClick={() => { setDraft(itemDraft(item)); setArchive(false); }}>编辑</button>
        </li>)}
      </ul>}
      {error && <div className="sa-planning-error" role="alert">
        <span>{error}</span>
        <button type="button" className="sa-personal-action" disabled={busy} onClick={() => {
          // A receipt may now point to a different month. Only retry a failed
          // lookup on explicit request, never when browsing another month.
          if (focused.current?.missing) focused.current = null;
          setDraft(null);
          setRefresh(current => current + 1);
        }}>重新读取</button>
      </div>}
      {notice && <p className="sa-planning-notice" role="status">{notice}</p>}
    </>}
    {calendar && calendarSheet && <AgendaCalendarSheets sheet={calendarSheet} snapshot={calendar} busy={calendarBusy} error={calendarError}
      close={() => { setCalendarSheet(null); setCalendarError(''); }}
      chooseCalendar={chooseCalendar} patch={patchCalendar} clear={clearCalendar} useFallback={useFallback} restore={restoreCalendar} />}
  </section>;
}

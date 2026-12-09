import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarCheck, X } from 'lucide-react';
import type { AgendaCalendarPatch, AgendaCalendarSnapshot, AgendaCalendarStatus } from './agenda-calendar';

const failures = new Set<AgendaCalendarStatus>(['denied', 'unsupported', 'failed']);

export function agendaCalendarStatusText(snapshot: AgendaCalendarSnapshot, timeWord: string) {
  switch (snapshot.status) {
    case 'never': return '还没有开启同步到手机日历';
    case 'off': return '已关闭同步到手机日历';
    case 'syncing': return '正在同步到手机日历…';
    case 'synced': return `已同步到手机日历 · ${snapshot.count} 项 · ${timeWord || '刚刚'}`;
    case 'empty': return '没有带日期的日程，手机日历里没有需要写入的内容';
    case 'denied': return '没有日历权限，无法写入手机日历';
    case 'unsupported': return '这台手机不允许星屿直接写入日历，同步已暂停';
    case 'failed': return '同步失败，稍后会自动重试';
    case 'fallback': return '已改用跳转日历，需在系统日历中手动保存';
  }
}

export function agendaCalendarButtonLabel(status: AgendaCalendarStatus) {
  switch (status) {
    case 'never': return '开启';
    case 'denied': return '去设置';
    case 'unsupported': return '改用跳转日历';
    case 'failed': return '重试';
    case 'syncing': return '';
    default: return '设置';
  }
}

export function AgendaCalendarRow({ snapshot, timeWord, busy, onAction }: {
  snapshot: AgendaCalendarSnapshot; timeWord: string; busy: boolean; onAction: () => void;
}) {
  const label = agendaCalendarButtonLabel(snapshot.status);
  return <div className="sa-calendar-sync-row" data-status={snapshot.status}>
    <span className="sa-calendar-sync-icon" aria-hidden="true"><CalendarCheck size={15} /></span>
    <div className="sa-calendar-sync-copy">
      <strong>手机日历</strong>
      <small role="status" className={failures.has(snapshot.status) ? 'is-error' : undefined}>{agendaCalendarStatusText(snapshot, timeWord)}</small>
    </div>
    {label && <button type="button" className="sa-personal-action" disabled={busy} onClick={onAction}>{label}</button>}
  </div>;
}

export type AgendaCalendarSheet = 'picker' | 'settings' | 'fallback' | null;

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [close]);
  return <div className="sa-sheet-overlay" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="sa-sheet" role="dialog" aria-modal="true" aria-label={title}>
      <div className="sa-sheet-header">
        <h3>{title}</h3>
        <button type="button" className="sa-personal-action" aria-label="关闭" onClick={close}><X size={16} /></button>
      </div>
      {children}
    </div>
  </div>;
}

function CalendarChoice({ calendars, chosen, pick, heading = true }: {
  calendars: AgendaCalendarSnapshot['calendars']; chosen: string | null; pick: (id: string) => void; heading?: boolean;
}) {
  return <>
    {heading && <p className="sa-sheet-section">写入哪个日历</p>}
    <div className="sa-calendar-list" role="radiogroup" aria-label="写入哪个日历">
      {calendars.map((calendar, index) => <label key={calendar.id} className={'sa-calendar-option' + (calendar.id === chosen ? ' is-selected' : '')}>
        <input type="radio" name="agenda-calendar" checked={calendar.id === chosen} onChange={() => pick(calendar.id)} />
        {calendar.name}{calendar.local && index === 0 ? '（默认）' : ''}
      </label>)}
    </div>
    <p className="sa-sheet-desc">账号同步的日历会同时出现在网络上的日历里。</p>
  </>;
}

export function AgendaCalendarSheets({ sheet, snapshot, busy, error, close, chooseCalendar, patch, clear, useFallback, restore }: {
  sheet: AgendaCalendarSheet; snapshot: AgendaCalendarSnapshot; busy: boolean; error: string; close: () => void;
  chooseCalendar: (calendarId: string) => void; patch: (change: AgendaCalendarPatch) => void;
  clear: () => void; useFallback: () => void; restore: () => void;
}) {
  const local = snapshot.calendars.find((calendar) => calendar.local)?.id ?? snapshot.calendars[0]?.id ?? null;
  const [chosen, setChosen] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => { setConfirmClear(false); }, [sheet]);
  const { settings } = snapshot;
  const change = (fields: Omit<AgendaCalendarPatch, 'revision'>) => patch({ revision: settings.revision, ...fields });
  const errorLine = error && <div className="sa-planning-error" role="alert">{error}</div>;
  return <>
    {sheet === 'picker' && <Sheet title="写入哪个日历" close={close}>
      <CalendarChoice calendars={snapshot.calendars} chosen={chosen ?? local} pick={setChosen} heading={false} />
      {errorLine}
      <div className="sa-sheet-footer">
        <button type="button" className="sa-personal-action primary" disabled={busy} onClick={() => chooseCalendar(chosen ?? local ?? '')}>使用这个日历</button>
      </div>
    </Sheet>}
    {sheet === 'settings' && <Sheet title="手机日历设置" close={close}>
      <label className="check-line">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(event) => change({ enabled: event.target.checked })} />
        <span>同步到手机日历</span>
      </label>
      {snapshot.status === 'fallback' && <div className="sa-calendar-restore">
        <p className="sa-sheet-desc">现在每项日程都要在系统日历里手动保存。</p>
        <button type="button" className="sa-personal-action" disabled={busy} onClick={restore}>恢复自动写入</button>
      </div>}
      <label className="check-line">
        <input type="checkbox" checked={settings.includeNotes} disabled={busy} onChange={(event) => change({ includeNotes: event.target.checked })} />
        <span>附带备注<small>关闭时只写入标题和时间。</small></span>
      </label>
      <label className="check-line">
        <input type="checkbox" checked={settings.reminderMinutes !== null} disabled={busy}
          onChange={(event) => change({ reminderMinutes: event.target.checked ? 10 : null })} />
        <span>在日历里设置提醒<small>提前 10 分钟提醒，提醒会显示日程标题。</small></span>
      </label>
      <CalendarChoice calendars={snapshot.calendars} chosen={snapshot.calendarId ?? local} pick={chooseCalendar} />
      <div className="sa-calendar-clear">
        {confirmClear ? <div className="sa-calendar-clear-confirm">
          <p>会从手机日历里删除 {snapshot.count} 项日程，星屿里的日程不受影响。</p>
          <div>
            <button type="button" className="sa-personal-action" disabled={busy} onClick={() => setConfirmClear(false)}>取消</button>
            <button type="button" className="sa-personal-action is-danger" disabled={busy} onClick={clear}>确认清除</button>
          </div>
        </div> : <button type="button" className="sa-calendar-clear-button" disabled={busy || !snapshot.count} onClick={() => setConfirmClear(true)}>清除手机日历里的星屿日程</button>}
      </div>
      <p className="sa-sheet-footnote">退出登录或切换账号时，会清除这个账号写入的日程。日程标题会显示在手机日历里。</p>
      {errorLine}
    </Sheet>}
    {sheet === 'fallback' && <Sheet title="改用跳转日历" close={close}>
      <p className="sa-sheet-desc">每项日程会打开系统日历的编辑页，由你手动保存。日程不会再自动写入。</p>
      {errorLine}
      <div className="sa-sheet-footer">
        <button type="button" className="sa-personal-action" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="sa-personal-action primary" disabled={busy} onClick={useFallback}>改为跳转</button>
      </div>
    </Sheet>}
  </>;
}

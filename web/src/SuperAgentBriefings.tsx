import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Bell, Play, Repeat2 } from 'lucide-react';
import { api } from './data';
import { briefingOccurrence } from '../../shared/briefing-timing.mjs';
import type { AgendaItem } from './SuperAgentAgenda';
import type { Settings } from './types';
import './superagent-agenda.css';

type Schedule = {
  cadence: 'daily' | 'weekly';
  weekday: number;
  time: string;
  timezone: string;
  enabled: boolean;
  revision: number;
  nextRunAt: string | null;
};
type Run = {
  id: string;
  status: 'succeeded' | 'failed';
  startedAt: string;
  finishedAt?: string | null;
  report: string;
  kind: 'manual' | 'scheduled';
};
type Snapshot = { schedule: Schedule | null; runs: Run[] };
type Draft = Omit<Schedule, 'nextRunAt'>;
const currentZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
const weekdays = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
const empty: Snapshot = { schedule: null, runs: [] };
const defaultSchedule = (): Draft => ({ cadence: 'daily', weekday: 1, time: '08:30', timezone: currentZone(), enabled: false, revision: 0 });
const scheduleFields = ({ nextRunAt: _nextRunAt, ...fields }: Schedule) => fields;
function formatTime(value: string, zone?: string) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
  } catch {
    return value;
  }
}
function demoNextRun(schedule: Draft) {
  if (!schedule.enabled) return null;
  return new Date(briefingOccurrence(schedule, Date.now(), 1).at).toISOString();
}
function demoRun(id: string, items: AgendaItem[]): Run {
  const now = new Date().toISOString();
  const events = items.filter(item => item.kind === 'event');
  const todos = items.filter(item => item.kind === 'todo' && !item.done);
  const lines = (list: AgendaItem[]) => list.length ? list.map(item => '• ' + item.title).join('\n') : '暂无';
  return {
    id, kind: 'manual', status: 'succeeded', startedAt: now, finishedAt: now,
    report: '日程\n' + lines(events) + '\n\n未完成待办\n' + lines(todos) + '\n\n进行中的目标\n• 整理下一周的研究计划',
  };
}

export function SuperAgentBriefings({ settings, active, demo = false, demoItems = [], reportId }: {
  settings: Settings;
  active: boolean;
  demo?: boolean;
  demoItems?: AgendaItem[];
  reportId?: string;
}) {
  const [snapshot, setSnapshot] = useState(empty);
  const [draft, setDraft] = useState(defaultSchedule);
  const [busy, setBusy] = useState<'save' | 'run' | null>(null);
  const [loaded, setLoaded] = useState(demo);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const initialized = useRef(false);
  const mutation = useRef(0);
  const manualId = useRef<string | null>(null);
  const signedIn = demo || !!settings.sessionToken;
  useEffect(() => {
    if (!reportId || !active) return;
    const result = document.getElementById('sa-briefing-' + reportId);
    if (result instanceof HTMLDetailsElement) {
      result.open = true;
      result.scrollIntoView({ block: 'nearest' });
    }
  }, [active, reportId, snapshot.runs]);
  useEffect(() => {
    if (!signedIn || !active || demo) return;
    const controller = new AbortController();
    let fetching = false;
    async function read(initial = false) {
      if (fetching || document.hidden) return;
      fetching = true;
      const version = mutation.current;
      try {
        const path = '/superagent/briefing' + (reportId ? '?' + new URLSearchParams({ run: reportId }) : '');
        const result = await api<Snapshot>(settings, path, undefined, 'GET', false, { fresh: true, signal: controller.signal });
        if (controller.signal.aborted || version !== mutation.current) return;
        setSnapshot(result);
        if (!initialized.current) {
          setDraft(result.schedule ? scheduleFields(result.schedule) : defaultSchedule());
          initialized.current = true;
        }
        setLoaded(true);
        if (initial) setError('');
      } catch (cause) {
        if (initial && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取周期安排。');
      } finally {
        fetching = false;
      }
    }
    void read(true);
    const timer = window.setInterval(() => void read(), 20_000);
    const onVisible = () => { if (!document.hidden) void read(!initialized.current); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, demo, refresh, reportId, settings, signedIn]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy('save');
    const pending = ++mutation.current;
    setError('');
    setNotice('');
    try {
      const { timezone, ...fields } = draft;
      const zone = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone.trim() }).resolvedOptions().timeZone;
      const body = { ...fields, timezone: zone };
      const next = demo
        ? { ...snapshot, schedule: { ...body, revision: body.revision + 1, nextRunAt: demoNextRun(body) } }
        : await api<Snapshot>(settings, '/superagent/briefing', body, 'PUT');
      mutation.current = pending + 1;
      setSnapshot(next);
      if (next.schedule) setDraft(scheduleFields(next.schedule));
      setNotice('已保存周期计划。');
    } catch (cause) {
      setError(cause instanceof RangeError ? '请输入有效时区，如 Asia/Shanghai。' : cause instanceof Error ? cause.message : '计划未保存。');
    } finally {
      setBusy(null);
    }
  }
  async function runNow() {
    if (busy) return;
    setBusy('run');
    const pending = ++mutation.current;
    setError('');
    setNotice('');
    const id = manualId.current ?? (manualId.current = crypto.randomUUID());
    try {
      const next = demo
        ? { ...snapshot, runs: [demoRun(id, demoItems), ...snapshot.runs] }
        : await api<Snapshot>(settings, '/superagent/briefing/run', { id });
      mutation.current = pending + 1;
      setSnapshot(next);
      setNotice(next.runs.find(run => run.id === id)?.status === 'failed' ? '生成失败，详情已记录。' : '已生成简报。');
      manualId.current = null;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法生成简报。');
    } finally {
      setBusy(null);
    }
  }

  const { schedule, runs } = snapshot;
  return <section className="sa-briefings" aria-label="周期简报">
    <header className="sa-planning-heading"><div><h3>周期简报</h3><p>按计划整理日历、待办和进行中的目标。</p></div></header>
    {!signedIn && <p className="sa-planning-empty">请先登录账号，创建周期计划。</p>}
    {signedIn && <>
      <div className="sa-briefing-status"><Repeat2 size={17} />
        <div><strong>{schedule ? (schedule.enabled ? '计划已启用' : '计划已暂停') : loaded ? '尚未设置计划' : '正在读取计划…'}</strong>
          {schedule?.nextRunAt && <small>下次运行 {formatTime(schedule.nextRunAt, schedule.timezone)} · {schedule.timezone}</small>}
        </div>
      </div>
      {loaded && <form className="sa-planning-form" aria-label="设置周期简报" onSubmit={(event) => void save(event)}>
        <div className="sa-planning-pair">
          <label>频率<select value={draft.cadence} onChange={event => setDraft({ ...draft, cadence: event.target.value as Draft['cadence'] })}>
            <option value="daily">每天</option><option value="weekly">每周</option>
          </select></label>
          <label>时间<input type="time" required value={draft.time} onChange={event => setDraft({ ...draft, time: event.target.value })} /></label>
        </div>
        {draft.cadence === 'weekly' && <label>星期<select value={draft.weekday} onChange={event => setDraft({ ...draft, weekday: Number(event.target.value) })}>
          {weekdays.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
        </select></label>}
        <label>时区<input value={draft.timezone} maxLength={80} required placeholder="Asia/Shanghai" onChange={event => setDraft({ ...draft, timezone: event.target.value })} /></label>
        <label className="sa-planning-check"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />启用定时简报</label>
        <div className="sa-planning-actions">
          <button className="sa-personal-action primary" type="submit" disabled={!!busy}>{busy === 'save' ? '正在保存…' : '保存计划'}</button>
          <button className="sa-personal-action" type="button" disabled={!!busy} onClick={() => void runNow()}><Play size={14} />{busy === 'run' ? '正在生成…' : '立即生成'}</button>
        </div>
        <small className="sa-briefing-channel"><Bell size={13} />定时运行会产生星屿通知。手动生成可在这里查看。</small>
      </form>}
      {error && <div className="sa-planning-error" role="alert">{error}<button className="sa-personal-action" type="button" disabled={!!busy} onClick={() => { initialized.current = false; setRefresh(value => value + 1); }}>重新读取</button></div>}
      {notice && <p className="sa-planning-notice" role="status">{notice}</p>}
      {loaded && <div className="sa-briefing-history">
        <h4>运行记录</h4>
        {reportId && !runs.some(run => run.id === reportId) && <p className="sa-planning-empty">这份报告已不在近期记录中。</p>}
        {!runs.length && <p className="sa-planning-empty">暂无记录。可先立即生成一份简报。</p>}
        {runs.map((run, index) => <details key={run.id} id={'sa-briefing-' + run.id} open={run.id === reportId || (!reportId && index === 0)}>
          <summary><time dateTime={run.startedAt}>{formatTime(run.startedAt)}</time><span>{run.kind === 'manual' ? '手动' : '定时'}</span><strong>{run.status === 'succeeded' ? '已生成' : '失败'}</strong></summary>
          <p>{run.report}</p>
        </details>)}
      </div>}
    </>}
  </section>;
}

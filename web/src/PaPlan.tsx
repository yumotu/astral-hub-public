import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  Clock3,
  Check,
  Archive,
  CalendarDays,
  Download,
  RefreshCw,
  ListChecks,
  X,
} from 'lucide-react';
import type { Planning, Run, DateAnchor } from './pa-planning';
import type { PaTimelineItem } from './PersonalAgentPage';
import { remainingMaterials, sourceLabels } from '../../shared/pa-execution.mjs';
import { wallTime } from '../../shared/pa-day-planner.mjs';
import { focusRange } from '../../shared/pa-focus-time.mjs';
import { budgetChoices, budgetMinutes } from './pa-plan-budget';
import { PaBookingNote } from './PaBookingNote';
import './pa-plan.css';

const label = {
  running: '正在安排',
  ready: '等待确认',
  partial: '资料不完整',
  stale: '需要重新规划',
  confirmed: '已加入日程',
  cancelled: '已停止',
  interrupted: '执行中断',
};
const stage: Record<string, string> = {
  observe: '正在核对日程和待办',
  prioritize: '正在整理优先级',
  verify: '正在检查时间冲突',
};
const wall = (minute: number) =>
  [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':');
type Item = NonNullable<Run['plan']>['slots'][number];
type Props = {
  engine: Planning;
  pinned: { current: boolean };
  onOpen: (entry: PaTimelineItem, trigger: HTMLButtonElement) => void;
  onAgenda: (id?: string) => void;
  onCalendar: (run: Run) => void;
  onPlan: (goal: string, budget?: number, model?: boolean, anchor?: DateAnchor) => void;
  onAdjust: (minutes: number) => void;
  onHide: () => void;
};

export function PlanHistory({
  engine,
  select,
}: {
  engine: Planning;
  select: (id: string) => void;
}) {
  const { history, historyError, pendingList } = engine;
  return (
    <details
      className="pa-plan-history"
      onToggle={(e) => {
        if (e.currentTarget.open) void engine.loadList();
      }}
    >
      <summary>
        <ListChecks size={17} aria-hidden />
        时间方案
        <ChevronDown size={16} aria-hidden />
      </summary>
      <p>此账号最近的方案。点按查看，不会重新执行。</p>
      {pendingList ? (
        <p role="status">读取中…</p>
      ) : historyError ? (
        <p role="alert">
          {historyError}
          <button onClick={() => void engine.loadList()}>重试</button>
        </p>
      ) : (
        history &&
        (history.runs.length ? (
          history.runs.map((r) => (
            <button key={r.id} type="button" disabled={engine.busy} onClick={() => select(r.id)}>
              <span>
                原始请求 · {r.goal}
                <small>
                  {r.request.date} · {r.bookedMinutes ?? r.request.budget} 分钟 ·{' '}
                  {r.continuedBy
                    ? '已有续排回执'
                    : r.carryExpired && !r.bookedMinutes
                      ? '原回执已清理'
                      : label[r.status]}
                </small>
              </span>
              <ChevronRight size={16} aria-hidden />
            </button>
          ))
        ) : (
          <p>还没有时间方案。试着说「明天上午有 40 分钟，帮我安排」。</p>
        ))
      )}
    </details>
  );
}

const staleMessage = {
  started: '首个时段已经开始，请重新核对空档。',
  ended: '原时间段已结束，请选择新的日期。',
  past: '原日期已过，请选择新的日期。',
  zone: '日历时区已变化，请重新选择日期。',
};

function planStatus(run: Run | undefined, busy?: string) {
  if (busy) return busy === 'confirm' ? '正在核对全部时段…' : '正在处理…';
  if (!run) return '';
  switch (run.status) {
    case 'running':
      return stage[run.stage] ?? '正在规划…';
    case 'partial':
      return '部分来源不可用，补齐后才可加入日程。';
    case 'confirmed':
      if (run.receipt?.items.some((item) => item.archived))
        return (
          '确认时加入 ' +
          run.receipt.ids.length +
          ' 项 · 已归档 ' +
          run.receipt.items.filter((item) => item.archived).length +
          ' 项'
        );
      return '已加入日程 · ' + run.receipt?.ids.length + ' 项';
    case 'cancelled':
      return '已停止，没有添加日程。';
    case 'interrupted':
      return '本次执行中断，可以继续核对。';
    case 'stale':
      if (run.continuedBy) return '这些暂缓项已有续排回执。';
      if (run.carryExpired) return '原回执已清理，无法继续加入日程。';
      return run.staleReason ? staleMessage[run.staleReason] : '来源或安排已变化，请重新规划。';
  }
  const { plan } = run;
  if (plan?.elapsed) return '所选时段已经结束。';
  if (plan?.allDay.length) return '有日程未标明时间，请先核对。';
  if (plan?.slots.length) return '排入 ' + plan.used + ' 分钟 · 剩余 ' + plan.remaining + ' 分钟';
  if (plan?.deferred.length && plan.deferred.every((i) => i.cost > run.request.budget)) {
    const min = Math.min(...plan.deferred.map((i) => i.cost));
    return '最短一项需要 ' + min + ' 分钟，请增加总时长。';
  }
  return plan?.deferred.length ? '当前没有足够的连续空档。' : '没有需要排入的事项。';
}

type PlanningAction = { run: Run; busy: boolean; onPlan: Props['onPlan'] };
function TargetDate({
  calendar,
  target,
  busy,
  onPick,
  label,
}: {
  calendar: NonNullable<Run['calendar']>;
  target: string;
  busy: boolean;
  onPick: (value: string) => void;
  label: string;
}) {
  return (
    <label>
      {label}
      <select value={target} disabled={busy} onChange={(e) => onPick(e.target.value)}>
        <option value="" disabled>
          请选择具体日期
        </option>
        {calendar.todayOpen && <option value={calendar.today}>{calendar.today} · 今天</option>}
        <option value={calendar.tomorrow}>{calendar.tomorrow} · 明天</option>
      </select>
    </label>
  );
}

function Remaining({ run, busy, onPlan }: PlanningAction) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const section = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { calendar, request } = run;
  const left: { title: string; cost: number; position: number }[] = remainingMaterials(run);
  useLayoutEffect(() => {
    if (!open) return;
    section.current?.querySelector('select')?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  if (!left.length || !calendar) return null;
  const close = () => {
    setDate('');
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div
      className="pa-replan pa-carry"
      ref={section}
      onKeyDown={(e) => {
        if (open && !busy && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <strong>暂缓 · {left.length} 项</strong>
      {left.map((item) => (
        <p key={item.position}>
          第 {item.position} 项 · {item.title} · {item.cost} 分钟
        </p>
      ))}
      <button
        type="button"
        ref={trigger}
        aria-expanded={open}
        disabled={busy}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <CalendarPlus size={16} aria-hidden />
        {open ? '收起续排' : '续排暂缓项'}
      </button>
      {open && (
        <>
          <TargetDate
            label="续排日期"
            calendar={calendar}
            busy={busy}
            target={date}
            onPick={setDate}
          />
          <small>
            仅安排暂缓项 · {wall(request.start)}–{wall(request.end)}
            {calendar.zone !== run.zone ? ' · ' + calendar.zone : ''}
          </small>
          <button
            type="button"
            className="pa-plan-confirm"
            disabled={busy || !date}
            onClick={() => onPlan('续排暂缓项', undefined, false, { date, zone: calendar.zone })}
          >
            预览续排
          </button>
        </>
      )}
    </div>
  );
}

function Replan({ run, busy, onPlan }: PlanningAction) {
  const [picked, setPicked] = useState('');
  const { calendar, plan, request } = run;
  const stale = run.status === 'stale' || plan?.elapsed;
  const alternate =
    run.status === 'ready' &&
    !!plan &&
    (!!plan.allDay.length || (!!request.focus && plan.deferred.length > 0)) &&
    request.date === calendar?.today;
  if (!stale && !alternate) return null;
  if (!calendar) return <p>请更新服务后重新核对日期。</p>;
  const { today, tomorrow, todayOpen, zone } = calendar;
  const choose =
    !alternate &&
    (run.staleReason === 'zone' ||
      (request.date !== tomorrow && (request.date !== today || !todayOpen)));
  const valid = picked === tomorrow || (picked === today && todayOpen);
  const target = alternate ? tomorrow : choose ? (valid ? picked : '') : request.date;
  const windowLabel = wallTime(request.start) + '–' + wallTime(request.end);
  const goal = request.focus
    ? (target === today ? '今天' : '明天') +
      ' ' +
      windowLabel +
      '，安排选中的 ' +
      request.focus.length +
      ' 项对话资料'
    : run.goal;
  return (
    <div className="pa-replan">
      {choose && (
        <TargetDate
          label="选择目标日期"
          calendar={calendar}
          target={target}
          busy={busy}
          onPick={setPicked}
        />
      )}
      {stale && request.focus && (
        <div className="pa-replan-items">
          {request.focus.map((item, i) => (
            <p key={i}>
              {item.title} · {item.cost} 分钟
            </p>
          ))}
        </div>
      )}
      <div>
        <button
          type="button"
          disabled={!target || busy}
          onClick={() => onPlan(goal, request.budget, false, { date: target, zone })}
        >
          {alternate ? <CalendarDays size={16} aria-hidden /> : <RefreshCw size={16} aria-hidden />}
          {alternate ? '改看明天' : choose ? '预览安排' : '重新规划'}
        </button>
        <small aria-live="polite">
          {target ? (target === request.date ? '仍排 ' : '目标 ') + target : '未选择日期'}
        </small>
      </div>
      {run.staleReason === 'zone' && <small>当前时区 · {zone}</small>}
    </div>
  );
}

function BudgetEditor({
  choice,
  minutes,
  busy,
  pinned,
  onCancel,
  onAdjust,
}: {
  choice: string;
  minutes: number;
  busy: boolean;
  pinned: Props['pinned'];
  onCancel: () => void;
  onAdjust: Props['onAdjust'];
}) {
  const custom = choice === 'custom';
  const [raw, setRaw] = useState(String(minutes));
  const hint = useId();
  const input = useRef<HTMLInputElement>(null);
  const value = budgetMinutes(custom ? raw : choice);
  const valid = value !== undefined && value !== minutes;
  useLayoutEffect(() => {
    const el = input.current;
    if (!custom || !el) return;
    el.focus({ preventScroll: true });
    el.select();
    const view = el.closest('.pa-stream');
    const form = el.form;
    const header = form?.closest('.pa-plan')?.querySelector('header');
    if (!view || !form || !header) return;
    // The keyboard can shrink the visible conversation after focus.
    const fit = () => {
      if (document.activeElement !== el) return;
      const frame = view.getBoundingClientRect();
      const box = form.getBoundingClientRect();
      const top = header.getBoundingClientRect().top;
      const target =
        box.bottom - top + 16 <= frame.height
          ? { top, bottom: box.bottom }
          : box.height + 16 <= frame.height
            ? box
            : el.getBoundingClientRect();
      pinned.current = false;
      if (target.bottom > frame.bottom - 8) view.scrollTop += target.bottom - frame.bottom + 8;
      else if (target.top < frame.top + 8) view.scrollTop += target.top - frame.top - 8;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(view);
    return () => observer.disconnect();
  }, [custom, pinned]);
  return (
    <form
      className="pa-budget-editor"
      aria-label="调整方案时长"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && value !== undefined && valid) onAdjust(value);
      }}
    >
      {custom && (
        <label>
          自定义总时长（分钟）
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            ref={input}
            value={raw}
            aria-invalid={value === undefined}
            aria-describedby={hint}
            disabled={busy}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.repeat)) e.preventDefault();
            }}
            onChange={(e) => setRaw(e.target.value)}
          />
        </label>
      )}
      <small id={hint} aria-live="polite">
        {value === undefined
          ? '请输入 5 到 480 的整数。'
          : value === minutes
            ? '与当前时长相同。'
            : '当前 ' + minutes + ' 分钟 · 预览不会加入日程。'}
      </small>
      <div>
        <button type="button" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" disabled={busy || !valid}>
          预览调整
        </button>
      </div>
    </form>
  );
}

export function PaPlan({
  engine,
  pinned,
  onOpen,
  onAgenda,
  onCalendar,
  onPlan,
  onAdjust,
  onHide,
}: Props) {
  const { run, current, busy } = engine;
  const [modelPrompt, showPrompt] = useState(false);
  const region = useRef<HTMLElement>(null);
  const plan = run?.plan;
  const [choice, setChoice] = useState('');
  const picker = useRef<HTMLSelectElement>(null);
  const adjustable =
    run?.status === 'ready' && !!plan && !plan.elapsed && !plan.allDay.length && !current?.error;
  const editing = adjustable && choice !== '';
  function cancelBudget() {
    setChoice('');
    picker.current?.focus();
  }
  const continuedBy = run?.receipt?.continuedBy ?? run?.continuedBy;
  const ok = adjustable && !editing && !!plan?.slots.length;
  const otherDeferred = run?.request.focus
    ? plan?.deferred.filter(
        (item) =>
          !run.comparison?.removed.some((prev) => prev.kind === item.kind && prev.id === item.id),
      )
    : undefined;
  const canCancel = run && ['partial', 'running', 'interrupted', 'ready'].includes(run.status);
  // Align the beginning of a tall response, especially its recovery actions.
  // Don't move a reader who is looking at a different part of the conversation.
  useLayoutEffect(() => {
    if (!region.current || !current || current.busy) return;
    const node = region.current;
    const view = node.closest('.pa-stream');
    if (!view) return;
    const card = node.getBoundingClientRect();
    const area = view.getBoundingClientRect();
    if (!pinned.current && (card.bottom < area.top || card.top >= area.bottom)) return;
    // A comparison can trigger the "back to bottom" row on the next scroll
    // event. Give it the full viewport before that row takes up space.
    if (
      run?.comparison ||
      card.top < area.top ||
      card.bottom > area.bottom ||
      card.height > area.height - 16
    ) {
      view.scrollTop += card.top - area.top - 8;
    }
    // The short pending row may have fit at the very end. Recheck after
    // expansion, before chat follow scrolls past the date to a later task.
    pinned.current = view.scrollHeight - view.scrollTop - view.clientHeight < 3;
  }, [current?.id, current?.error, run?.status, run?.comparison?.budget, pinned]);
  if (!current) return null;
  const open = (item: Item, trigger: HTMLButtonElement) => {
    const { kind, id, title, reason } = item;
    if (kind === 'focus') return;
    onOpen(
      {
        kind,
        id,
        title,
        reason,
        occurredAt: item.occurredAt ?? new Date(run!.createdAt).toISOString(),
        sourceRef: { type: kind, id },
        action: { type: ('open-' + kind) as PaTimelineItem['action']['type'] },
      },
      trigger,
    );
  };
  return (
    <section
      className="pa-plan"
      tabIndex={-1}
      aria-label="时间方案"
      ref={region}
      onKeyDown={(e) => {
        if (editing && !busy && e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          cancelBudget();
        }
      }}
    >
      <header>
        <Clock3 size={17} aria-hidden />
        <strong>
          {run?.receipt && '原方案 · '}
          {run ? <time>{run.request.date}</time> : '时间方案'}
          {run && !adjustable && (
            <>
              {' '}
              · <span>{run.bookedMinutes ?? run.request.budget} 分钟</span>
            </>
          )}
        </strong>
        {adjustable && (
          <label className="pa-budget-select">
            <select
              aria-label="调整总时长"
              ref={picker}
              disabled={busy}
              value={choice || String(run.request.budget)}
              onChange={(e) =>
                setChoice(e.target.value === String(run.request.budget) ? '' : e.target.value)
              }
            >
              {budgetChoices(run.request.budget, run.comparison?.budget).map((minutes) => (
                <option value={minutes} key={minutes}>
                  {minutes} 分钟{minutes === run.comparison?.budget ? ' · 原' : ''}
                </option>
              ))}
              <option value="custom">自定义</option>
            </select>
            <ChevronDown size={15} aria-hidden />
          </label>
        )}
        <button type="button" disabled={busy} aria-label="收起方案" onClick={onHide}>
          <X size={17} aria-hidden />
        </button>
      </header>
      {editing && (
        <BudgetEditor
          choice={choice}
          minutes={run.request.budget}
          pinned={pinned}
          busy={busy}
          onCancel={cancelBudget}
          onAdjust={onAdjust}
        />
      )}
      {!!current.error && (
        <p role="alert">
          {current.error}
          <button type="button" disabled={busy} onClick={() => void engine.refresh()}>
            重新读取
          </button>
        </p>
      )}
      {run && !editing && !current.error && !run.receipt && !run.comparison && (
        <p className="pa-plan-goal">
          <small>原始请求</small>
          {run.goal}
        </p>
      )}
      {!current.error && (
        <div className={run?.receipt ? 'pa-plan-export' : undefined}>
          <div role="status">{editing ? '下方仍是当前方案' : planStatus(run, current.busy)}</div>
          {run?.receipt && (
            <button type="button" disabled={busy} onClick={() => onCalendar(run)}>
              <Download size={16} aria-hidden />
              导出本轮
            </button>
          )}
        </div>
      )}
      {run && !editing && !current.error && !continuedBy && !run.carryExpired && (
        <Replan key={JSON.stringify(run.calendar)} run={run} busy={busy} onPlan={onPlan} />
      )}
      {run?.receipt && (
        <div className="pa-plan-rows">
          {current.error && <p>以下为上次读取的回执，当前日程待核对。</p>}
          {run.receipt.items.map((i, index) => {
            const position = run.receipt?.positions?.[index];
            if (i.archived)
              return (
                <div key={i.id} className="pa-plan-archive">
                  <Archive size={16} aria-hidden />
                  <span>
                    第 {position ?? index + 1} 项 · 已归档
                    <PaBookingNote booking={i} />
                  </span>
                </div>
              );
            return (
              <button
                type="button"
                key={i.id}
                disabled={busy || !!current.error}
                onClick={() => onAgenda(i.id)}
              >
                <Check size={16} aria-hidden />
                <span>
                  {i.title}
                  <small>
                    {position && '第 ' + position + ' 项 · '}
                    {i.date} <time>{focusRange(i.time, i.focusMinutes) ?? i.time ?? '未定时'}</time>
                  </small>
                  <PaBookingNote booking={i} />
                </span>
                <ChevronRight size={16} aria-hidden />
              </button>
            );
          })}
        </div>
      )}
      {run?.receipt && !current.error && (
        <Remaining key={JSON.stringify(run.calendar)} run={run} busy={busy} onPlan={onPlan} />
      )}
      {continuedBy && !current.error && (
        <button type="button" disabled={busy} onClick={() => void engine.open(continuedBy)}>
          查看续排回执
          <ChevronRight size={16} aria-hidden />
        </button>
      )}
      {run?.carryFrom && !editing && !current.error && !run.carryExpired && (
        <button type="button" disabled={busy} onClick={() => void engine.open(run.carryFrom!)}>
          返回原回执
        </button>
      )}
      {run && plan && (
        <>
          {run.comparison && !editing && (
            <div className="pa-comparison">
              <strong>
                从 {run.comparison.budget} 分钟调整到 {run.request.budget} 分钟
              </strong>
              <p>
                保留 {run.comparison.kept.length} 项
                {run.comparison.saved > 0 ? '，腾出 ' + run.comparison.saved + ' 分钟' : ''}
              </p>
              {run.comparison.added.map((i) => (
                <p key={i.kind + i.id}>
                  新增 · {i.kind === 'focus' && '第 ' + i.id + ' 项 '}
                  {i.title}
                </p>
              ))}
              {run.comparison.removed.map((i) => (
                <p key={i.kind + i.id}>
                  暂缓 · {i.kind === 'focus' && '第 ' + i.id + ' 项 '}
                  {i.title}
                </p>
              ))}
            </div>
          )}
          <div className="pa-plan-rows">
            {plan.slots.map((item) => {
              const content = (
                <>
                  <span className="pa-plan-time">
                    {item.start}
                    <small>{item.end}</small>
                  </span>
                  <span>
                    {item.title}
                    <small>
                      {item.kind === 'focus' && '第 ' + item.id + ' 项 · '}
                      {item.estimated ? '预计 ' : ''}
                      {item.cost} 分钟 · {item.reason}
                    </small>
                  </span>
                </>
              );
              return item.kind === 'focus' || editing ? (
                <div key={item.id} className="pa-plan-selected">
                  {content}
                </div>
              ) : (
                <button
                  key={item.kind + item.id}
                  type="button"
                  onClick={(e) => open(item, e.currentTarget)}
                  aria-label={'查看依据 ' + item.title}
                >
                  {content}
                  <ChevronRight size={16} aria-hidden />
                </button>
              );
            })}
          </div>
          {plan.allDay.map((i) => (
            <button type="button" key={i.id} onClick={() => onAgenda(i.id)}>
              <CalendarDays size={16} aria-hidden />
              {i.title}
            </button>
          ))}
          {ok && (
            <>
              {!!otherDeferred?.length && (
                <p>
                  未排入 · {otherDeferred.map((i) => '第 ' + i.id + ' 项 ' + i.title).join('、')}
                </p>
              )}
              <p>
                {run.request.focus
                  ? '确认后只新增以上时段，原文和书签保持不变。'
                  : '仅新增以上 ' +
                    plan.slots.length +
                    ' 个专注时段。原待办、邮件和授权状态保持不变。'}
              </p>
              <button
                type="button"
                className="pa-plan-confirm"
                disabled={busy}
                onClick={() => void engine.change('confirm')}
              >
                <CalendarPlus size={17} aria-hidden />
                全部加入日程 · {plan.slots.length} 项
              </button>
            </>
          )}
        </>
      )}
      {run && !editing && (
        <details>
          <summary>
            安排依据与暂缓事项
            <ChevronDown size={16} aria-hidden />
          </summary>
          {(current.error || run.receipt || run.comparison) && (
            <p className="pa-plan-goal">
              <small>原始请求</small>
              {run.goal}
            </p>
          )}
          <p>
            {run.zone} · {wall(run.request.start)}–{wall(run.request.end)} ·{' '}
            {run.mode === 'local' ? '按时间与优先级' : '模型辅助排序'}
          </p>
          {Object.entries(run.sources).map(([k, info]) => (
            <p key={k}>
              {sourceLabels[k as keyof typeof sourceLabels]} ·{' '}
              {info.state === 'ok' ? '已核对' : info.state === 'pending' ? '等待读取' : '读取失败'}
            </p>
          ))}
          {run.model === 'failed' && <p>模型辅助暂不可用</p>}
          {plan?.blocked.map((b) => (
            <p key={b.id}>
              已避开 {b.start}–{b.end}
              {b.estimated ? '（时长估算）' : ''} · {b.title}
            </p>
          ))}
          {plan?.deferred.map((i) => (
            <p key={i.kind + i.id}>
              暂缓 · {i.title} · {i.why}
            </p>
          ))}
          {plan?.unplaced.map((i) => (
            <p key={i.kind + i.id}>待核对 · {i.title}</p>
          ))}
          {!!plan?.unexamined && <p>另有 {plan.unexamined} 项未参与本次排序。</p>}
          {!run.request.focus && run.calendar && run.mode === 'local' && run.status === 'ready' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                showPrompt(true);
                void engine.loadList();
              }}
            >
              了解模型辅助排序
            </button>
          )}
          {modelPrompt && (
            <div>
              {engine.pendingList ? (
                <p>正在检查可用性…</p>
              ) : engine.historyError ? (
                <p role="alert">{engine.historyError}</p>
              ) : engine.history?.modelAvailable ? (
                <>
                  <p>
                    将目标和所需事项的标题交给已配置的模型，可能产生调用费用。只读排序，日程仍由你确认。
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      showPrompt(false);
                      onPlan(run.goal, run.request.budget, true, {
                        date: run.request.date,
                        zone: run.zone,
                      });
                    }}
                  >
                    使用模型重新排序
                  </button>
                </>
              ) : (
                <p>此服务尚未启用模型辅助。</p>
              )}
              <button type="button" onClick={() => showPrompt(false)}>
                关闭说明
              </button>
            </div>
          )}
        </details>
      )}
      {run && !editing && !current.error && (
        <footer>
          {(run.status === 'partial' || run.status === 'interrupted') && (
            <button type="button" disabled={busy} onClick={() => void engine.change('retry')}>
              <RefreshCw size={16} aria-hidden />
              重试未完成步骤
            </button>
          )}
          {run.parentId && run.comparison && (
            <button type="button" disabled={busy} onClick={() => void engine.open(run.parentId!)}>
              返回原方案
            </button>
          )}
          {canCancel && (
            <button type="button" disabled={busy} onClick={() => void engine.change('cancel')}>
              {run.status === 'running' ? '停止规划' : '放弃方案'}
            </button>
          )}
          {run.receipt && (
            <button type="button" disabled={busy} onClick={() => void engine.refresh()}>
              <RefreshCw size={16} aria-hidden />
              核对日程
            </button>
          )}
          {run.receipt && (
            <button type="button" onClick={() => onAgenda()}>
              打开日程
            </button>
          )}
        </footer>
      )}
    </section>
  );
}

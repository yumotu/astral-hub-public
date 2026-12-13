import { useLayoutEffect, useRef, useState } from 'react';
import {
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  Clock3,
  Check,
  CalendarDays,
  RefreshCw,
  ListChecks,
  X,
} from 'lucide-react';
import type { Planning, Run, DateAnchor } from './pa-planning';
import type { PaTimelineItem } from './PersonalAgentPage';
import { sourceLabels } from '../../shared/pa-execution.mjs';
import { wallTime } from '../../shared/pa-day-planner.mjs';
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
  onPlan: (goal: string, budget?: number, model?: boolean, anchor?: DateAnchor) => void;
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
                  {r.request.date} · {r.request.budget} 分钟 · {label[r.status]}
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

function Replan({ run, busy, onPlan }: { run: Run; busy: boolean; onPlan: Props['onPlan'] }) {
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
        <label>
          选择目标日期
          <select value={target} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            <option value="" disabled>
              请选择具体日期
            </option>
            {todayOpen && <option value={today}>{today} · 今天</option>}
            <option value={tomorrow}>{tomorrow} · 明天</option>
          </select>
        </label>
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

export function PaPlan({ engine, pinned, onOpen, onAgenda, onPlan, onHide }: Props) {
  const { run, current, busy } = engine;
  const [modelPrompt, showPrompt] = useState(false);
  const region = useRef<HTMLElement>(null);
  const plan = run?.plan;
  const ok =
    run?.status === 'ready' && !!plan?.slots.length && !plan.allDay.length && !current?.error;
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
    if (card.top < area.top || card.bottom > area.bottom || card.height > area.height - 16) {
      view.scrollTop += card.top - area.top - 8;
      pinned.current = view.scrollHeight - view.scrollTop - view.clientHeight < 3;
    }
  }, [current?.id, current?.error, run?.status, pinned]);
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
    <section className="pa-plan" tabIndex={-1} aria-label="时间方案" ref={region}>
      <header>
        <Clock3 size={17} aria-hidden />
        <strong>
          {run?.request.date ?? '时间方案'}
          {run ? ' · ' + run.request.budget + ' 分钟' : ''}
        </strong>
        <button type="button" disabled={busy} aria-label="收起方案" onClick={onHide}>
          <X size={17} aria-hidden />
        </button>
      </header>
      {!!current.error && (
        <p role="alert">
          {current.error}
          <button type="button" disabled={busy} onClick={() => void engine.refresh()}>
            重新读取
          </button>
        </p>
      )}
      {run && !current.error && !run.receipt && !run.comparison && (
        <p className="pa-plan-goal">
          <small>原始请求</small>
          {run.goal}
        </p>
      )}
      {!current.error && (
        <div role="status">
          {current.busy
            ? current.busy === 'confirm'
              ? '正在核对全部时段…'
              : '正在处理…'
            : !run
              ? ''
              : run.status === 'running'
                ? (stage[run.stage] ?? '正在规划…')
                : run.status === 'partial'
                  ? '部分来源不可用，补齐后才可加入日程。'
                  : run.status === 'confirmed'
                    ? '已加入日程 · ' + run.receipt?.ids.length + ' 项'
                    : run.status === 'stale'
                      ? run.staleReason
                        ? staleMessage[run.staleReason]
                        : '来源或安排已变化，请重新规划。'
                      : run.status === 'cancelled'
                        ? '已停止，没有添加日程。'
                        : run.status === 'interrupted'
                          ? '本次执行中断，可以继续核对。'
                          : plan?.elapsed
                            ? '所选时段已经结束。'
                            : plan?.allDay.length
                              ? '有日程未标明时间，请先核对。'
                              : plan?.slots.length
                                ? '排入 ' + plan.used + ' 分钟 · 剩余 ' + plan.remaining + ' 分钟'
                                : plan?.deferred.length
                                  ? '当前没有足够的连续空档。'
                                  : '没有需要排入的事项。'}
        </div>
      )}
      {run && !current.error && (
        <Replan key={JSON.stringify(run.calendar)} run={run} busy={busy} onPlan={onPlan} />
      )}
      {run?.receipt && (
        <div className="pa-plan-rows">
          {run.receipt.items.map((i) => (
            <button type="button" key={i.id} onClick={() => onAgenda(i.id)} disabled={i.archived}>
              <Check size={16} aria-hidden />
              <span>
                {i.archived ? '已归档' : i.title}
                <small>
                  {i.date} {i.time}
                </small>
              </span>
              {!i.archived && <ChevronRight size={16} aria-hidden />}
            </button>
          ))}
        </div>
      )}
      {run && plan && (
        <>
          {run.comparison && (
            <div className="pa-comparison">
              <strong>
                从 {run.comparison.budget} 分钟调整到 {run.request.budget} 分钟
              </strong>
              <p>
                保留 {run.comparison.kept.length} 项
                {run.comparison.saved > 0 ? '，腾出 ' + run.comparison.saved + ' 分钟' : ''}
              </p>
              {run.comparison.added.map((i) => (
                <p key={i.kind + i.id}>新增 · {i.title}</p>
              ))}
              {run.comparison.removed.map((i) => (
                <p key={i.kind + i.id}>暂缓 · {i.title}</p>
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
                      {item.estimated ? '预计 ' : ''}
                      {item.cost} 分钟 · {item.reason}
                    </small>
                  </span>
                </>
              );
              return item.kind === 'focus' ? (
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
              {run.request.focus && plan.deferred.length > 0 && (
                <p>未排入 · {plan.deferred.map((i) => i.title).join('、')}</p>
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
      {run && (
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
      {run && !current.error && (
        <footer>
          {(run.status === 'partial' || run.status === 'interrupted') && (
            <button type="button" disabled={busy} onClick={() => void engine.change('retry')}>
              <RefreshCw size={16} aria-hidden />
              重试未完成步骤
            </button>
          )}
          {run.status === 'ready' && !plan?.elapsed && (
            <p>可以继续说「改成 {run.request.budget === 20 ? 40 : 20} 分钟」。</p>
          )}
          {canCancel && (
            <button type="button" disabled={busy} onClick={() => void engine.change('cancel')}>
              {run.status === 'running' ? '停止规划' : '放弃方案'}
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

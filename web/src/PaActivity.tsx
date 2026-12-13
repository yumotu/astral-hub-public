import { Activity, Check, ChevronRight, CircleAlert, Clock3, Inbox } from 'lucide-react';
import type { PaActivity, activityState } from './pa-agentcore';
import './pa-activity.css';

type Snapshot = ReturnType<typeof activityState>;
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

function moment(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return null;
  const today = new Date();
  return (
    <time dateTime={value}>
      {date.toDateString() === today.toDateString() ? clock.format(date) : day.format(date)}
    </time>
  );
}

export function PaActivityButton({ activity, show }: { activity: Snapshot; show: () => void }) {
  const n = activity.open.length;
  return (
    <button
      type="button"
      className="pa-activity-entry"
      aria-label="查看活动"
      aria-haspopup="dialog"
      aria-description={n + ' 项未结束，' + activity.needsAction + ' 项需要处理'}
      onClick={show}
    >
      <Activity size={17} strokeWidth={1.75} aria-hidden />
      <span>活动</span>
      {n > 0 && <b>{n > 99 ? '99+' : n}</b>}
      {activity.needsAction > 0 && <i aria-hidden />}
    </button>
  );
}

function ActivityRows({
  items,
  label,
  locate,
}: {
  items: PaActivity[];
  label: string;
  locate: (item: PaActivity) => void;
}) {
  if (!items.length) return null;
  return (
    <section aria-label={label} className="pa-activity-group">
      <h3>{label}</h3>
      {items.map((item) => {
        const Icon =
          item.phase === 'attention' || item.label === '执行失败'
            ? CircleAlert
            : item.phase === 'working'
              ? Activity
              : item.phase === 'past' && item.label !== '已停止'
                ? Check
                : Clock3;
        return (
          <button
            type="button"
            key={item.target + ':' + item.id}
            data-phase={item.phase}
            onClick={() => locate(item)}
          >
            <Icon size={18} strokeWidth={1.75} aria-hidden />
            <span>
              <strong>{item.text}</strong>
              <small>
                {item.target === 'turn' ? '对话' : '委派'} · {item.label}
              </small>
            </span>
            {moment(item.at)}
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden />
          </button>
        );
      })}
    </section>
  );
}

export function PaActivityPanel({
  activity,
  locate,
  error,
  refresh,
  offline,
  historyFailed,
  readHistory,
  delegated,
  loading,
}: {
  activity: Snapshot;
  locate: (item: PaActivity) => void;
  error: string;
  refresh: () => void;
  offline: boolean;
  historyFailed: boolean;
  readHistory: () => void;
  delegated: boolean;
  loading: boolean;
}) {
  const { open, recent } = activity;
  return (
    <div className="pa-activity-list">
      <p>{delegated ? '独立委派' : '当前对话与独立委派'} · 选择一项定位到正文</p>
      {offline && <p role="status">当前未连接，活动可能已变化。</p>}
      {!offline && historyFailed && (
        <div role="status" className="pa-notice">
          对话记录暂时无法读取
          <button type="button" onClick={readHistory}>
            重试读取对话
          </button>
        </div>
      )}
      {!offline && error && (
        <div role="status" className="pa-notice">
          委派进度暂时无法更新
          <button type="button" onClick={refresh}>
            刷新任务
          </button>
        </div>
      )}
      {loading && <p role="status">正在读取活动…</p>}
      {!offline && !loading && !error && !historyFailed && !open.length && !recent.length && (
        <div className="pa-activity-empty">
          <Inbox size={26} strokeWidth={1.5} aria-hidden />
          <strong>暂无活动</strong>
          <span>发送消息后，可以在这里查看进度。</span>
        </div>
      )}
      <ActivityRows
        items={open.filter((i) => i.phase === 'attention')}
        label="需要你处理"
        locate={locate}
      />
      <ActivityRows
        items={open.filter((i) => i.phase !== 'attention')}
        label="进行中"
        locate={locate}
      />
      <ActivityRows items={recent} label="最近结果" locate={locate} />
    </div>
  );
}

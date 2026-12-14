import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';

type Tone = 'accent' | 'success' | 'warning' | 'danger' | undefined;

export function Pill({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="learning-pill" data-tone={tone}>
      {children}
    </span>
  );
}

export function Inline({
  tone,
  title,
  text,
  action,
}: {
  tone: 'info' | 'success' | 'danger';
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="learning-inline"
      data-tone={tone}
      role={tone === 'danger' ? 'alert' : 'status'}
    >
      <span className="learning-inline-icon" aria-hidden="true">
        {tone === 'danger' ? (
          <CircleAlert />
        ) : tone === 'success' ? (
          <CircleCheck />
        ) : (
          <LoaderCircle size={16} className="spin" />
        )}
      </span>
      <span className="learning-inline-copy">
        <b>{title}</b>
        {text && <span>{text}</span>}
        {action}
      </span>
    </div>
  );
}

export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  return (
    <span
      className="learning-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <span style={{ transform: `scaleX(${total ? Math.min(1, done / total) : 0})` }} />
    </span>
  );
}

/** 读取失败：说明是没加载出来，而不是没有记录。 */
export function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="page-empty">
      <span className="page-empty-icon" aria-hidden="true">
        <CircleAlert />
      </span>
      <strong>{what}没有加载出来</strong>
      <p>请检查与服务器的连接，然后重新加载。</p>
      <button type="button" className="secondary" onClick={onRetry}>
        重新加载
      </button>
    </div>
  );
}

export function Skeleton() {
  const lines = (wide = false) => (
    <span className="learning-skel-lines">
      {wide && <span className="learning-skel learning-skel-title" />}
      <span className="learning-skel" />
      <span className="learning-skel" />
      <span className="learning-skel learning-skel-mid" />
    </span>
  );
  return (
    <div className="learning-skeleton" aria-hidden="true">
      <div className="page-card learning-card learning-skel-body">{lines(true)}</div>
      <div className="page-card learning-card">
        <span className="learning-skel-row">
          <span className="learning-skel learning-skel-icon" />
          {lines()}
        </span>
        <span className="learning-skel-row">
          <span className="learning-skel learning-skel-icon" />
          {lines()}
        </span>
      </div>
    </div>
  );
}

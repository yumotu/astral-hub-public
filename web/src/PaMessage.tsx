import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import './pa-message.css';

const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function PaMessage({
  role,
  text,
  children,
  completed,
  asked,
}: {
  role: 'user' | 'assistant';
  text: ReactNode;
  children?: ReactNode;
  completed?: string;
  asked?: string;
}) {
  // A saved turn only guarantees the time of the question.
  const timestamp = completed || asked;
  const date = timestamp && Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp) : null;
  const when = date && (completed ? '回复时间 ' : '提问时间 ') + date.toLocaleString('zh-CN');
  return (
    <div className="pa-message" data-role={role}>
      {role === 'assistant' && text ? (
        <div className="pa-author">
          <Sparkles size={17} aria-hidden />
          <strong>星屿</strong>
          {when && date && (
            <time dateTime={date.toISOString()} title={when} aria-label={when}>
              {clock.format(date)}
            </time>
          )}
        </div>
      ) : null}
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

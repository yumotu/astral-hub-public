import { useLayoutEffect, useRef, useState } from 'react';
import type { PaRequest } from './PersonalAgentPage';
import type { Run } from './pa-planning';
import type { AgendaDrafts } from './agenda-draft';
import { calendarBatchText } from './agenda-calendar-export';
import { calendarSnapshot } from './pa-plan-calendar';
import { PaBookingNote } from './PaBookingNote';
import { focusRange } from '../../shared/pa-focus-time.mjs';
import './pa-plan-calendar.css';

type Props = {
  run: Run;
  request: PaRequest;
  live: () => boolean;
  drafts: AgendaDrafts;
  onClose: () => void;
};

function download(text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
  link.download = '星屿-本轮日程.ics';
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
}

export default function PaPlanCalendar({ run, request, live, drafts, onClose }: Props) {
  const operation = useRef<AbortController | null>(null);
  const lastVerified = useRef(run);
  const [preview, setPreview] = useState<ReturnType<typeof calendarSnapshot>>();
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function check(save = false) {
    if (operation.current || !live()) return;
    const controller = new AbortController();
    operation.current = controller;
    const active = () => !controller.signal.aborted && live();
    setChecking(true);
    setNotice('');
    setError('');
    try {
      // Finish hashing before the last fresh read. From validating the response
      // to requesting a download there must be no asynchronous gap.
      const text = save && preview ? await calendarBatchText(preview.events) : undefined;
      if (!active()) return;
      const { run: latest } = await request<{ run: Run }>(
        '/personal-agent/runs/' + encodeURIComponent(run.id),
        undefined,
        'GET',
        controller.signal,
      );
      if (!active()) return;
      let next;
      try {
        next = calendarSnapshot(lastVerified.current, latest, drafts);
      } catch (cause) {
        setPreview(undefined);
        setError(cause instanceof Error ? cause.message : '请返回核对日程。');
        return;
      }
      lastVerified.current = latest;
      setPreview(next);
      if (text) {
        if (JSON.stringify(next) !== JSON.stringify(preview)) {
          setNotice('日程已变化，未下载。请核对后再下载。');
          return;
        }
        download(text);
        setNotice('已请求下载，请在浏览器中核对。');
      }
    } catch {
      if (active()) {
        setPreview(undefined);
        setError('暂时无法核对本轮日程，未下载。');
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (active()) setChecking(false);
    }
  }

  useLayoutEffect(() => {
    void check();
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [run.id]);

  return (
    <section className="pa-plan-calendar">
      <p>仅含本轮名称和日期时间，不含备注或续排。按导入设备当地时间显示。</p>
      {error && <p role="alert">{error}</p>}
      {(checking || notice) && <p role="status">{checking ? '正在核对日程…' : notice}</p>}
      {preview && (
        <>
          {preview.events.length ? (
            <ol aria-label="即将导出的日程" tabIndex={0}>
              {preview.events.map((event) => (
                <li key={event.id} value={event.position}>
                  <strong>{event.title}</strong>
                  <time dateTime={event.date}>{event.date}</time>{' '}
                  <span>
                    {event.time
                      ? (focusRange(event.time, event.focusMinutes, { compact: true }) ??
                        event.time)
                      : '全天'}
                  </span>
                  <PaBookingNote booking={event} />
                </li>
              ))}
            </ol>
          ) : (
            <p>本轮日程已全部归档，没有可导出的事项。</p>
          )}
          {!!preview.skipped && !!preview.events.length && (
            <p>第 {preview.archived.join('、')} 项已归档，不导出。</p>
          )}
        </>
      )}
      <footer>
        <button type="button" onClick={onClose}>
          返回回执
        </button>
        {error && (
          <button type="button" onClick={() => void check()}>
            重新核对
          </button>
        )}
        {!!preview?.events.length && (
          <button type="button" disabled={checking} onClick={() => void check(true)}>
            下载 {preview.events.length} 项 · .ics
          </button>
        )}
      </footer>
    </section>
  );
}

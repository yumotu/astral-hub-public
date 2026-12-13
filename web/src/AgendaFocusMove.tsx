import { useEffect, useMemo, useState } from 'react';
import {
  checkFocusMove,
  focusScheduleChanged,
  moveDigest,
  moveIdentity,
} from '../../shared/pa-focus-overlap.mjs';
import { focusMinutes } from '../../shared/pa-focus-time.mjs';
import { minutes, wallTime } from '../../shared/pa-day-planner.mjs';
import type { AgendaDraft } from './agenda-draft';
import type { AgendaItem } from './SuperAgentAgenda';
import type { Settings } from './types';
import { api } from './data';
import { readAgendaItems } from './pa-material-agenda';
import { projectLabels } from './project-finder';

// The editor normally reads one month. A reschedule needs both sides of
// midnight, even at a year boundary. Read once per edit, not per keystroke.
export function useFocusMove(
  settings: Settings,
  draft: AgendaDraft | null,
  demoItems?: AgendaItem[],
) {
  const [refresh, reload] = useState(0);
  const target = draft?.original && focusScheduleChanged(draft.original, draft) ? draft : null;
  const id = target?.id;
  const revision = target?.revision;
  const request = useMemo(
    () => (id ? { id, revision } : null),
    [id, revision, refresh, settings.url, settings.sessionToken, demoItems],
  );
  const [snapshot, setSnapshot] = useState<{ request: typeof request; rows?: AgendaItem[] }>();
  useEffect(() => {
    if (!request) {
      setSnapshot(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      try {
        const rows =
          demoItems ??
          (
            await api<{ items: AgendaItem[] }>(
              settings,
              '/superagent/agenda',
              undefined,
              'GET',
              false,
              { fresh: true, signal },
            )
          ).items;
        readAgendaItems(rows);
        if (
          rows.some(
            (row) =>
              !Number.isSafeInteger(row.revision) ||
              row.revision < 1 ||
              typeof row.notes !== 'string',
          )
        )
          throw Error();
        if (!signal.aborted) setSnapshot({ request, rows });
      } catch {
        if (!signal.aborted) setSnapshot({ request });
      }
    }
    void read();
    return () => controller.abort();
  }, [request, demoItems]);
  const rows = snapshot?.request === request ? snapshot.rows : undefined;
  const duration = target && focusMinutes(target);
  const check = useMemo(() => {
    if (!target || !rows) return;
    const result = checkFocusMove(rows, target);
    return { ...result, identity: moveIdentity(target, result.proof) };
  }, [rows, id, revision, target?.date, target?.time, duration]);
  const [stamp, setStamp] = useState<{ check: typeof check; digest?: string }>();
  const [consent, accept] = useState<typeof check>();
  useEffect(() => {
    accept(undefined);
    if (!check) {
      setStamp(undefined);
      return;
    }
    let active = true;
    void moveDigest(check.identity).then(
      (digest) => {
        if (active) setStamp({ check, digest });
      },
      () => {
        if (active) setStamp({ check });
      },
    );
    return () => {
      active = false;
    };
  }, [check]);
  const current = check && stamp?.check === check ? stamp : undefined;
  const failed =
    (!!request && snapshot?.request === request && !rows) || (!!current && !current.digest);
  const confirmed = !!check && consent === check;
  return {
    target,
    check,
    duration,
    failed,
    confirmed,
    ready: !target || !!(current?.digest && (confirmed || !check?.hits.length)),
    fields: current?.digest ? { focusOverlaps: current.digest } : {},
    confirm: (value: boolean) => accept(value ? check : undefined),
    recheck: () => reload((n) => n + 1),
  };
}

type Move = ReturnType<typeof useFocusMove>;

function interval(start: number, end: number) {
  const at = (n: number) => {
    const days = Math.floor(n / 1440);
    const day =
      days === 0
        ? ''
        : days === 1
          ? '次日 '
          : days === -1
            ? '前日 '
            : Math.abs(days) + ' 天' + (days < 0 ? '前 ' : '后 ');
    return day + wallTime(n - days * 1440);
  };
  const sameDay = Math.floor(start / 1440) === Math.floor(end / 1440);
  return at(start) + '–' + (sameDay ? wallTime(end % 1440) : at(end));
}

export function AgendaFocusMove({
  move,
  disabled,
  fill,
}: {
  move: Move;
  disabled: boolean;
  fill: (time: string) => void;
}) {
  const { target, check, duration, failed } = move;
  const [filled, setFilled] = useState('');
  if (!target || !duration) return null;
  if (failed)
    return (
      <div className="sa-move-note">
        <p role="alert">暂时无法核对日程，修改尚未保存。</p>
        <button
          type="button"
          className="sa-personal-action"
          disabled={disabled}
          onClick={move.recheck}
        >
          重新核对
        </button>
      </div>
    );
  if (!check)
    return (
      <p className="sa-move-note" role="status">
        正在核对日程…
      </p>
    );
  const { hits, next, unscheduled } = check;
  const labels = projectLabels(hits.map((h) => ({ id: h.id, name: h.title })));
  const row = (h: (typeof hits)[number]) => (
    <li key={h.id}>
      <span>{labels.get(h.id)}</span>
      <span>
        {interval(h.start, h.end)}
        {h.estimated ? ' · 估算' : ''}
      </span>
    </li>
  );
  const hint = filled === target.date + target.time ? '已填入下一档，尚未保存。' : '';
  return (
    <div className="sa-move-note" role="group" aria-label="核对改期">
      {!hits.length ? (
        <p role="status">{hint || '与已定时的日程没有重叠。'}</p>
      ) : (
        <>
          <strong role="status">与 {hits.length} 项日程重叠</strong>
          <ul>{hits.slice(0, 3).map(row)}</ul>
          {hits.length > 3 && (
            <details>
              <summary>另外 {hits.length - 3} 项重叠日程</summary>
              <ul>{hits.slice(3).map(row)}</ul>
            </details>
          )}
          {hits.some((h) => h.estimated) && <p>时长未知的日程按 60 分钟估算。</p>}
          {next ? (
            <button
              type="button"
              className="sa-personal-action"
              disabled={disabled}
              onClick={() => {
                setFilled(target.date + next);
                fill(next);
              }}
            >
              填入下一档 · {next}–{wallTime(minutes(next) + duration)}
            </button>
          ) : (
            <p>当天余下时间没有连续 {duration} 分钟空档。</p>
          )}
          <label className="sa-move-keep">
            <input
              type="checkbox"
              disabled={disabled}
              checked={move.confirmed}
              onChange={(e) => move.confirm(e.currentTarget.checked)}
            />
            我确认保留重叠
          </label>
        </>
      )}
      {unscheduled > 0 && <p>当天另有 {unscheduled} 项未定时，未计算占用。</p>}
    </div>
  );
}

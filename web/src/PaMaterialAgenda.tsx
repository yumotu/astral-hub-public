import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { PaRequest } from './PersonalAgentPage';
import { agendaWindow, readAgendaItems, type MaterialAgendaItem } from './pa-material-agenda';

type Props = {
  request: PaRequest;
  available: boolean;
  scheduledIds: string[];
  agendaCovered?: boolean;
  onAgenda: (id?: string) => void;
};

export function PaMaterialAgenda({
  request,
  available,
  scheduledIds,
  agendaCovered,
  onAgenda,
}: Props) {
  const [items, setItems] = useState<MaterialAgendaItem[]>();
  const [now, setNow] = useState(() => new Date());
  const [failed, setFailed] = useState(false);
  const [refresh, reload] = useState(0);
  const [notice, setNotice] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const origin = useRef<string | undefined>(undefined);
  const load = useRef(request);
  load.current = request;

  // Open only while the user is reading this section. The minute tick is
  // purely local. Returning from an editor or another app refreshes the data.
  useEffect(() => {
    if (!available || agendaCovered) return;
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const date = new Date();
      setNow(date);
      timer = setTimeout(tick, 60010 - date.getSeconds() * 1000 - date.getMilliseconds());
    }
    function refreshVisible() {
      tick();
      if (!document.hidden) reload((n) => n + 1);
    }
    tick();
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('astral:agenda-changed', refreshVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('astral:agenda-changed', refreshVisible);
    };
  }, [available, agendaCovered]);

  useEffect(() => {
    if (!available || agendaCovered) return;
    const control = new AbortController();
    setFailed(false);
    void load
      .current<{ items: MaterialAgendaItem[] }>(
        '/superagent/agenda',
        undefined,
        'GET',
        control.signal,
      )
      .then(({ items }) => {
        if (control.signal.aborted) return;
        setItems(readAgendaItems(items));
      })
      .catch(() => {
        if (!control.signal.aborted) setFailed(true);
      });
    return () => control.abort();
  }, [refresh, available, agendaCovered]);

  useLayoutEffect(() => {
    const id = origin.current,
      container = root.current;
    if (!container || !id || agendaCovered) return;
    origin.current = undefined;
    const target = container.querySelector<HTMLButtonElement>(
      '[data-agenda-id="' + CSS.escape(id) + '"]',
    );
    const summary = container.parentElement?.querySelector('summary');
    if (!target) setNotice('原事项已不在当前列表中，请到日程与待办核对。');
    // Don't steal focus from another action taken while the read was pending.
    const active = document.activeElement;
    if (active !== document.body && active !== container.closest('dialog') && active !== target)
      return;
    const group = target?.closest<HTMLDetailsElement>('.pa-agenda-group');
    if (group) group.open = true;
    const anchor = target ?? summary;
    anchor?.focus({ preventScroll: true });
    anchor?.scrollIntoView({ block: 'nearest' });
  }, [items]);

  const view = agendaWindow(items ?? [], scheduledIds, now);
  const { next, own, missing, day, minute } = view;
  const pinned = next && scheduledIds.includes(next.id);
  const render = (item: MaterialAgendaItem) => {
    const lead = item === next;
    const when = item.date === day ? '今天' : item.date;
    const text = [
      when,
      item.time,
      item.done ? '已完成' : item.kind === 'todo' ? '待办' : item.time ? '开始' : '未定时',
      lead && pinned && '· 来自本轮',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <button
        type="button"
        key={item.id}
        data-agenda-id={item.id}
        className={'pa-resource-target' + (lead ? ' pa-agenda-next' : '')}
        onClick={() => {
          origin.current = item.id;
          setNotice('');
          onAgenda(item.id);
        }}
      >
        <span>
          <small>{text}</small>
          <strong>{item.title}</strong>
        </span>
        <ChevronRight size={16} aria-hidden />
      </button>
    );
  };
  const group = (title: string, rows: MaterialAgendaItem[], expanded = false, receipt = false) => {
    if (!rows.length && !receipt) return null;
    return (
      <details className="pa-agenda-group" open={expanded && (receipt || rows.length <= 3)}>
        <summary>
          <span>{title}</span>
          <small>{receipt ? rows.length + missing : rows.length}</small>
          <ChevronRight aria-hidden />
        </summary>
        {receipt && pinned && <p>下一项已在上方显示。</p>}
        {receipt && missing > 0 && <p>{missing} 项已不在当前日程中，请核对。</p>}
        {rows.filter((row) => row !== next).map(render)}
      </details>
    );
  };
  return (
    <div className="pa-material-agenda" ref={root}>
      {notice && <p role="status">{notice}</p>}
      {!available || failed || !items ? (
        <>
          {!available ? (
            <p>连接后可查看日程。</p>
          ) : failed ? (
            <p role="status">
              日程暂时无法读取。
              <button
                className="pa-resource-link"
                type="button"
                onClick={() => {
                  setItems(undefined);
                  reload((n) => n + 1);
                }}
              >
                重试
              </button>
            </p>
          ) : (
            <p role="status">正在核对日程…</p>
          )}
          {!!scheduledIds.length && (
            <p>本轮已加入 {new Set(scheduledIds).size} 项，当前状态待核对。</p>
          )}
        </>
      ) : (
        <>
          <div className="pa-agenda-heading">
            <h4>账号近期安排</h4>
            <small>今天 {minute}</small>
          </div>
          {next ? (
            <>
              <p className="pa-agenda-lead">下一项</p>
              {render(next)}
            </>
          ) : (
            <p>暂无定时安排。</p>
          )}
          {group('本轮已加入', own, true, scheduledIds.length > 0)}
          {group(
            '接下来',
            view.upcoming.filter((row) => row !== next),
          )}
          {group('今天未定时', view.today, true)}
          {group('逾期待办', view.overdue)}
          {group('未排期待办', view.undated)}
          {group('今天早些时候', view.earlier)}
        </>
      )}
      <button type="button" className="pa-resource-link" onClick={() => onAgenda()}>
        打开日程与待办
      </button>
    </div>
  );
}

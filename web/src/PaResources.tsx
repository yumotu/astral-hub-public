import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, CalendarDays, Files, NotebookText, ChevronRight } from 'lucide-react';
import type { PaRequest } from './PersonalAgentPage';
import type { PiTurn, Settings } from './types';
import { ChatFiles } from './ChatFiles';
import { materialIndex, markPin, readPins } from './pa-materials';
import './pa-resources.css';
type Row = {
  id: string;
  date: string | null;
  time: string | null;
  title: string;
  kind: string;
  done: boolean;
};
type Props = {
  ownerKey: string;
  conversation?: string;
  turns: PiTurn[];
  more: boolean;
  failed: boolean;
  loading: boolean;
  onOlder: () => void;
  settings: Settings;
  request: PaRequest;
  available: boolean;
  scheduledIds: string[];
  onJump: (turnId: string) => void;
  onAgenda: (id?: string) => void;
};
function Agenda({
  request,
  available,
  scheduledIds,
  onAgenda,
}: Pick<Props, 'request' | 'available' | 'scheduledIds' | 'onAgenda'>) {
  const [list, setList] = useState<Row[]>();
  const [err, setErr] = useState(false);
  const [attempt, reload] = useState(0);
  const load = useRef(request);
  load.current = request;
  useEffect(() => {
    if (!available) return;
    const control = new AbortController();
    setErr(false);
    void load
      .current<{ items: Row[] }>('/superagent/agenda', undefined, 'GET', control.signal)
      .then(({ items }) => {
        if (!Array.isArray(items)) throw Error();
        if (!control.signal.aborted) setList(items.filter((t) => !t.done));
      })
      .catch(() => {
        if (!control.signal.aborted) setErr(true);
      });
    return () => control.abort();
  }, [attempt, available]);
  const byId = new Set(scheduledIds);
  const own = list?.filter((i) => byId.has(i.id)) ?? [];
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const upcoming =
    list
      ?.filter((i) => !byId.has(i.id) && i.date && i.date >= today)
      .sort((a, b) =>
        ((a.date ?? '') + (a.time ?? '')).localeCompare((b.date ?? '') + (b.time ?? '')),
      )
      .slice(0, 5) ?? [];
  const render = (item: Row) => (
    <button
      key={item.id}
      type="button"
      className="pa-resource-target"
      onClick={() => onAgenda(item.id)}
    >
      <span>
        <small>{[item.date, item.time].filter(Boolean).join(' ')}</small>
        {item.title}
      </span>
      <ChevronRight size={16} aria-hidden />
    </button>
  );
  return (
    <div>
      {!available ? (
        <p>连接后可查看日程。</p>
      ) : err ? (
        <p role="status">
          日程暂时无法读取。<button onClick={() => reload((n) => n + 1)}>重试</button>
        </p>
      ) : !list ? (
        <p role="status">正在核对日程…</p>
      ) : (
        <>
          {!!own.length && (
            <>
              <h4>本轮已加入</h4>
              {own.map(render)}
            </>
          )}
          <h4>账号近期安排</h4>
          {upcoming.length ? upcoming.map(render) : <p>暂无其他近期安排。</p>}
        </>
      )}
      <button type="button" className="pa-resource-link" onClick={() => onAgenda()}>
        打开日程与待办
      </button>
    </div>
  );
}
export default function PaResources(props: Props) {
  const { conversation, turns, ownerKey, settings, onJump } = props;
  const { files, minutes } = useMemo(() => materialIndex(turns), [turns]);
  const key = 'astral.pa.pins.v1:' + JSON.stringify([ownerKey, conversation]);
  const [pins, setPins] = useState<string[]>(() => {
    try {
      return readPins(localStorage, key);
    } catch {
      return [];
    }
  });
  const [warning, setWarning] = useState('');
  const pinned = useMemo(() => {
    const byId = new Map(minutes.map((m) => [m.id, m]));
    return pins.flatMap((id) => byId.get(id) ?? []);
  }, [pins, minutes]);
  function toggle(id: string) {
    try {
      setPins(markPin(localStorage, key, id, !pins.includes(id)));
      setWarning('');
    } catch {
      setWarning('重点备忘未保存，请检查本机存储空间或移除较早的标记。');
    }
  }
  useEffect(() => {
    const refresh = (e: StorageEvent) => {
      if (e.key === key || !e.key) setPins(readPins(localStorage, key));
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);
  const [showCalendar, show] = useState(false);
  function entry(m: (typeof minutes)[number]) {
    const added = pins.includes(m.id);
    return (
      <div key={m.id} className="pa-minute">
        <button type="button" onClick={() => onJump(m.id)} aria-label={'定位原文 ' + m.question}>
          <strong>{m.question}</strong>
          {m.excerpt && <span>{m.excerpt}</span>}
        </button>
        <button
          type="button"
          aria-label={(added ? '移出重点备忘 ' : '记为重点备忘 ') + m.question}
          aria-pressed={added}
          onClick={() => toggle(m.id)}
        >
          <Bookmark size={18} fill={added ? 'currentColor' : 'none'} aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <div className="pa-resources">
      <p>
        {conversation
          ? '文件与纪要来自已加载的 ' + minutes.length + ' 轮对话。'
          : props.scheduledIds.length
            ? '已加入的专注时段可在日程里核对。'
            : '选择一段对话后可查看文件与纪要。'}
      </p>
      {props.failed && (
        <p role="alert">
          部分对话资料未能读取。
          <button
            className="pa-resource-link"
            type="button"
            disabled={props.loading}
            onClick={props.onOlder}
          >
            重新读取资料
          </button>
        </p>
      )}
      {props.loading && <p role="status">正在读取对话资料…</p>}
      {warning && <p role="status">{warning}</p>}
      <details>
        <summary>
          <Files />
          文件<small>{files.length}</small>
          <ChevronRight />
        </summary>
        {files.length && conversation ? (
          <ChatFiles
            settings={settings}
            conversation={conversation}
            files={files.map((t) => t.file)}
          />
        ) : (
          !props.failed && !props.loading && <p>已加载的消息中没有文件。</p>
        )}
      </details>
      <details onToggle={(e) => show(e.currentTarget.open)}>
        <summary>
          <CalendarDays />
          日程<small>近期安排</small>
          <ChevronRight />
        </summary>
        {showCalendar && <Agenda {...props} />}
      </details>
      <details>
        <summary>
          <NotebookText />
          对话纪要<small>{minutes.length}</small>
          <ChevronRight />
        </summary>
        {minutes.length ? (
          <>
            <p>从原文摘取，点按定位到对话。</p>
            {minutes.map(entry)}
          </>
        ) : (
          !props.failed && !props.loading && <p>还没有可整理的对话。</p>
        )}
      </details>
      <details>
        <summary>
          <Bookmark />
          重点备忘录<small>{pinned.length}</small>
          <ChevronRight />
        </summary>
        {pinned.length ? pinned.map(entry) : <p>在对话纪要里点书签即可标记，仅保留在本机。</p>}
        {pins.length > pinned.length && (
          <p>另有 {pins.length - pinned.length} 条标记的原文尚未加载或已不可用。</p>
        )}
      </details>
      {props.more && !props.failed && (
        <button
          className="pa-resource-link"
          type="button"
          disabled={props.loading}
          onClick={props.onOlder}
        >
          {props.loading ? '正在读取…' : '加载更早的资料'}
        </button>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  History,
  Bookmark,
  CalendarDays,
  Files,
  MessageSquare,
  NotebookText,
  ChevronRight,
  Search,
  X,
} from 'lucide-react';
import type { PaRequest } from './PersonalAgentPage';
import type { PiTurn, Settings } from './types';
import { ChatFiles } from './ChatFiles';
import { PaMaterialFocus, type FocusProps } from './PaMaterialFocus';
import {
  materialIndex,
  markPin,
  readPins,
  removeUnavailablePins,
  searchMaterialText,
  type MaterialSearch,
} from './pa-materials';
import type { FindHit } from './pa-transcript';
import type { usePaConversationHistory } from './pa-conversation-history';
import './pa-resources.css';
type Row = {
  id: string;
  date: string | null;
  time: string | null;
  title: string;
  kind: string;
  done: boolean;
};
const fileTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const fileKinds = { upload: '我上传的', reply: '星屿回复', supplement: '我的补充' };
function LocalFind({
  label,
  query,
  onChange,
  count,
  more,
  onOlder,
  complete,
}: {
  label: string;
  query: string;
  onChange: (s: string) => void;
  count: number;
  more: boolean;
  complete: boolean;
  onOlder?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    const drawer = el?.closest('dialog');
    const header = drawer?.querySelector('.pa-source-header');
    if (!el || !drawer || !header) return;
    const fit = () => {
      if (document.activeElement !== el) return;
      const top = header.getBoundingClientRect().bottom + 8;
      const bottom = drawer.getBoundingClientRect().bottom - 8;
      const field = el.getBoundingClientRect();
      const result = el.closest('details')?.querySelector('.pa-minute')?.getBoundingClientRect();
      const last =
        result && result.bottom - field.top < bottom - top ? result.bottom : field.bottom;
      if (field.top < top) drawer.scrollTop += field.top - top;
      else if (last > bottom) drawer.scrollTop += last - bottom;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(drawer);
    el.addEventListener('focus', fit);
    return () => {
      observer.disconnect();
      el.removeEventListener('focus', fit);
    };
  }, []);
  return (
    <>
      <div className="pa-material-find">
        <Search size={16} aria-hidden />
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          aria-label={label}
          placeholder={label}
          value={query}
          autoComplete="off"
          maxLength={120}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
        {query && (
          <button
            type="button"
            aria-label="清空查找"
            onClick={() => {
              onChange('');
              input.current?.focus();
            }}
          >
            <X size={16} aria-hidden />
          </button>
        )}
      </div>
      {query.trim() && !count && (
        <>
          <p role="status">{complete ? '已查至最早，没有匹配。' : '已加载的问答中没有匹配。'}</p>
          {more && onOlder && (
            <button type="button" className="pa-resource-link" onClick={onOlder}>
              加载更早的资料
            </button>
          )}
        </>
      )}
    </>
  );
}
type Props = FocusProps & {
  ownerKey: string;
  conversation?: string;
  turns: PiTurn[];
  more: boolean;
  failed: boolean;
  initialReady: boolean;
  loading: boolean;
  onOlder: () => void;
  recover: ReturnType<typeof usePaConversationHistory>['recover'];
  settings: Settings;
  request: PaRequest;
  available: boolean;
  scheduledIds: string[];
  resume?: MaterialSearch;
  onJump: (turnId: string, hit?: FindHit, search?: MaterialSearch) => void;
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
function Passage({ hit }: { hit: FindHit }) {
  const before = Array.from(hit.before);
  const after = Array.from(hit.after);
  return (
    <>
      {before.length > 13 ? '…' : ''}
      {before.slice(-13).join('')}
      <mark data-short={hit.match.length <= 10 ? '' : undefined}>{hit.match}</mark>
      {after.slice(0, 17).join('')}
      {after.length > 17 ? '…' : ''}
    </>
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
  const [progress, setProgress] = useState<
    'reading' | 'failed' | 'limit' | 'stopped' | 'end' | 'found'
  >();
  const inFlight = useRef<AbortController | null>(null);
  const [pendingRemoval, selectUnavailable] = useState<string>();
  const [query, setQuery] = useState(props.resume?.group === 'notes' ? props.resume.query : '');
  const [pinQuery, setPinQuery] = useState(
    props.resume?.group === 'pins' ? props.resume.query : '',
  );
  const resumeGroup = useRef<HTMLDetailsElement>(null);
  const resumeItem = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const group = resumeGroup.current;
    if (!group) return;
    group.open = true;
    if (props.resume?.group === 'files') {
      const drawer = group.closest('dialog');
      if (drawer) drawer.scrollTop = props.resume.offset;
      if (!resumeItem.current) setWarning('这份文件的来源已更新，请重新选择。');
    }
    const item = resumeItem.current ?? group.querySelector('summary');
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'nearest' });
  }, []);
  const pinned = useMemo(() => {
    const byId = new Map(minutes.map((m) => [m.id, m]));
    return pins.flatMap((id) => byId.get(id) ?? []);
  }, [pins, minutes]);
  const shown = useMemo(() => searchMaterialText(minutes, turns, query), [minutes, turns, query]);
  const shownPins = useMemo(
    () => searchMaterialText(pinned, turns, pinQuery),
    [pinned, turns, pinQuery],
  );
  const visible = new Set(pinned.map((m) => m.id));
  const missing = pins.filter((id) => !visible.has(id));
  const allRead =
    !props.more &&
    !props.failed &&
    !props.loading &&
    !!conversation &&
    props.available &&
    props.initialReady;
  const stop = () => {
    inFlight.current?.abort();
    inFlight.current = null;
    setProgress('stopped');
  };
  useEffect(
    () => () => {
      inFlight.current?.abort();
    },
    [],
  );
  async function recover() {
    if (!missing.length || inFlight.current || props.loading || !props.available) return;
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setProgress('reading');
    try {
      const result = await props.recover(missing, ctrl.signal);
      if (!ctrl.signal.aborted) setProgress(result);
    } finally {
      if (inFlight.current === ctrl) inFlight.current = null;
    }
  }
  function removeMissing() {
    if (!allRead || !pendingRemoval || !missing.includes(pendingRemoval)) return;
    try {
      setPins(removeUnavailablePins(localStorage, key, [pendingRemoval]));
      setWarning('');
    } catch {
      setWarning('未能移除本机标记，请检查存储权限。');
    }
    selectUnavailable(undefined);
  }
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
  const [notesOpen, setNotesOpen] = useState(false);
  const inlineOlder =
    notesOpen &&
    !!query.trim() &&
    !shown.length &&
    props.available &&
    props.more &&
    !props.failed &&
    !props.loading;
  const [selectFrom, setSelectFrom] = useState<'notes' | 'pins'>();
  const origin = useRef<HTMLButtonElement>(null);
  const amount = props.focusDrafts.get(key)?.items.length ?? 0;
  function arrange(from: 'notes' | 'pins') {
    return (
      <button
        className="pa-resource-link"
        type="button"
        onClick={(e) => {
          origin.current = e.currentTarget;
          setSelectFrom(from);
        }}
      >
        {amount ? '继续安排 · ' + amount : '安排时间'}
      </button>
    );
  }
  useEffect(() => {
    if (!selectFrom) origin.current?.focus();
  }, [selectFrom]);
  function entry({ minute: m, hit }: (typeof shown)[number], group: 'notes' | 'pins') {
    const added = pins.includes(m.id);
    const lookup = hit
      ? { group, query: group === 'pins' ? pinQuery : query, id: m.id }
      : undefined;
    return (
      <div key={m.id} className="pa-minute">
        <button
          type="button"
          onClick={() => onJump(m.id, hit, lookup)}
          aria-label={'定位原文 ' + m.question}
          ref={props.resume?.group === group && props.resume.id === m.id ? resumeItem : undefined}
          aria-description={hit && (hit.role === 'user' ? '提问' : '回答') + '中匹配 ' + hit.match}
        >
          <strong>{hit?.role === 'user' ? <Passage hit={hit} /> : m.question}</strong>
          {hit?.role === 'assistant' ? (
            <span>
              <Passage hit={hit} />
            </span>
          ) : (
            !hit && m.excerpt && <span>{m.excerpt}</span>
          )}
          {hit && <small>{hit.role === 'user' ? '提问' : '回答'} · 定位原句</small>}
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
  const overview = (
    <div className="pa-resources" hidden={!!selectFrom}>
      <p>
        {conversation
          ? '文件与纪要来自已加载的 ' + turns.length + ' 轮对话。'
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
      {props.loading && progress !== 'reading' && <p role="status">正在读取对话资料…</p>}
      {warning && <p role="status">{warning}</p>}
      <details ref={props.resume?.group === 'files' ? resumeGroup : undefined}>
        <summary>
          <Files />
          文件<small>{files.length}</small>
          <ChevronRight />
        </summary>
        {files.length && conversation
          ? files.map(({ id, turn, file, kind, topic, createdAt, duplicate, position }) => {
              const date = Number.isFinite(Date.parse(createdAt))
                ? fileTime.format(new Date(createdAt))
                : '';
              const meta = [date, duplicate && '同名 ' + duplicate].filter(Boolean).join(' · ');
              const excerpt =
                topic.length > 48
                  ? topic.slice(0, 48).replace(/[\ud800-\udbff]$/u, '') + '…'
                  : topic;
              const source = [fileKinds[kind], position && '附件 ' + position, excerpt]
                .filter(Boolean)
                .join(' · ');
              const label = [source, meta].filter(Boolean).join('，');
              const returning =
                props.resume?.group === 'files' &&
                props.resume.id === id &&
                props.resume.turn === turn &&
                props.resume.kind === kind;
              return (
                <div className="pa-file-item" key={id}>
                  <ChatFiles
                    settings={settings}
                    conversation={conversation}
                    files={[file]}
                    context={{ label, meta: date || '点击预览', duplicate }}
                  />
                  {turn ? (
                    <button
                      type="button"
                      className="pa-file-source"
                      ref={returning ? resumeItem : undefined}
                      aria-label={'定位原消息，' + file.name + '，' + label}
                      onClick={(e) =>
                        onJump(turn, undefined, {
                          group: 'files',
                          id,
                          turn,
                          kind,
                          offset: e.currentTarget.closest('dialog')?.scrollTop ?? 0,
                        })
                      }
                    >
                      <MessageSquare size={15} aria-hidden />
                      <span>{source}</span>
                      <ChevronRight size={15} aria-hidden />
                    </button>
                  ) : (
                    <p>来源不完整，无法定位。</p>
                  )}
                </div>
              );
            })
          : !props.failed && !props.loading && <p>已加载的消息中没有文件。</p>}
      </details>
      <details onToggle={(e) => show(e.currentTarget.open)}>
        <summary>
          <CalendarDays />
          日程<small>{props.scheduledIds.length ? '本轮与近期' : '近期安排'}</small>
          <ChevronRight />
        </summary>
        {showCalendar && <Agenda {...props} />}
      </details>
      <details
        ref={props.resume?.group === 'notes' ? resumeGroup : undefined}
        onToggle={(e) => setNotesOpen(e.currentTarget.open)}
      >
        <summary>
          <NotebookText />
          对话纪要<small>{minutes.length}</small>
          <ChevronRight />
        </summary>
        {!minutes.length && amount > 0 && arrange('notes')}
        {minutes.length ? (
          <>
            {minutes.length >= 8 && (
              <LocalFind
                label="查找已加载的纪要"
                query={query}
                onChange={setQuery}
                count={shown.length}
                complete={allRead}
                more={inlineOlder}
                onOlder={props.onOlder}
              />
            )}
            {(!query.trim() || shown.length > 0 || amount > 0) && (
              <div className="pa-material-line">
                <small role="status">
                  {query.trim() ? '匹配 ' + shown.length + ' 条问答' : '点按定位原文'}
                </small>
                {arrange('notes')}
              </div>
            )}
            {shown.map((row) => entry(row, 'notes'))}
          </>
        ) : (
          !props.failed && !props.loading && <p>还没有可整理的对话。</p>
        )}
      </details>
      <details
        ref={props.resume?.group === 'pins' ? resumeGroup : undefined}
        onToggle={(e) => {
          if (!e.currentTarget.open) {
            if (inFlight.current) stop();
            selectUnavailable(undefined);
          }
        }}
      >
        <summary>
          <Bookmark />
          重点备忘录<small>{pins.length}</small>
          <ChevronRight />
        </summary>
        {!pins.length && <p>在对话纪要里点书签即可标记，仅保留在本机。</p>}
        {!!missing.length && (
          <div className="pa-restore-pins">
            <p role="status">
              {allRead
                ? '已读到最早，仍有 ' + missing.length + ' 条标记的原文不可用。'
                : progress === 'reading'
                  ? '正在找回已标记的原文…'
                  : (progress === 'limit'
                      ? '已读取 5 页。'
                      : progress === 'stopped'
                        ? '已停止查找。'
                        : '') +
                    '还有 ' +
                    missing.length +
                    ' 条标记的原文未加载。'}
            </p>
            {progress === 'reading' ? (
              <button type="button" className="pa-resource-link" onClick={stop}>
                停止查找
              </button>
            ) : (
              props.more &&
              !props.failed &&
              props.available && (
                <button
                  type="button"
                  className="pa-resource-link"
                  disabled={props.loading}
                  onClick={recover}
                  aria-label="找回已标记的原文"
                >
                  <History size={16} aria-hidden />
                  找回原文 · 最多 5 页
                </button>
              )
            )}
            {allRead &&
              missing.map((id) => (
                <div key={id} className="pa-missing-pin">
                  {pendingRemoval === id ? (
                    <>
                      <p>只移除本机标记，不删除对话。</p>
                      <button type="button" onClick={() => selectUnavailable(undefined)}>
                        取消
                      </button>
                      <button type="button" onClick={removeMissing}>
                        确认移除
                      </button>
                    </>
                  ) : (
                    <>
                      <span>标记 · {id.slice(-8)}</span>
                      <button
                        type="button"
                        className="pa-resource-link"
                        onClick={() => selectUnavailable(id)}
                      >
                        移除标记
                      </button>
                    </>
                  )}
                </div>
              ))}
          </div>
        )}
        {(pinned.length >= 8 || !!pinQuery) && (
          <LocalFind
            label="查找已加载的备忘"
            query={pinQuery}
            onChange={setPinQuery}
            count={shownPins.length}
            more={false}
            complete={allRead && !missing.length}
          />
        )}
        {!missing.length && !!pins.length && progress === 'found' && (
          <p role="status">已找回全部原文。</p>
        )}
        {!pinned.length && amount > 0 && !!pins.length && arrange('pins')}
        {!!pinned.length && (
          <div className="pa-material-line">
            <small role="status">
              {pinQuery.trim() ? '匹配 ' + shownPins.length + ' 条备忘' : '点按定位原文'}
            </small>
            {arrange('pins')}
          </div>
        )}
        {shownPins.map((row) => entry(row, 'pins'))}
      </details>
      {props.more && !props.failed && !inlineOlder && (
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
  return (
    <>
      {selectFrom && (
        <PaMaterialFocus
          {...props}
          allRead={allRead}
          room={key}
          source={selectFrom}
          minutes={minutes}
          pins={pins}
          onBack={() => setSelectFrom(undefined)}
        />
      )}
      {overview}
    </>
  );
}

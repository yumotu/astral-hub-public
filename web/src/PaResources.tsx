import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import {
  History,
  Bookmark,
  CalendarDays,
  Files,
  MessageSquare,
  NotebookText,
  ChevronRight,
  ChevronDown,
  Search,
  X,
} from 'lucide-react';
import type { PaRequest } from './PersonalAgentPage';
import type { PlanReceipt } from './pa-booking';
import type { PiTurn, Settings } from './types';
import { ChatFiles } from './ChatFiles';
import { PaMaterialAgenda } from './PaMaterialAgenda';
import { PaMaterialFocus, type FocusProps } from './PaMaterialFocus';
import {
  filterMaterialFiles,
  fileTextHit,
  materialIndex,
  markPin,
  readPins,
  removeUnavailablePins,
  searchMaterialText,
  type MaterialSearch,
  type FileSource,
} from './pa-materials';
import type { FindHit } from './pa-transcript';
import type { ExcerptSelection } from './pa-excerpts';
import type { usePaConversationHistory } from './pa-conversation-history';
import './pa-resources.css';
const PaExcerpts = lazy(() => import('./PaExcerpts'));
const fileTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const fileKinds = { upload: '我上传的', reply: '星屿回复', supplement: '我的补充' };
type SearchProps = {
  label: string;
  query: string;
  onChange: (s: string) => void;
};
function SearchInput({
  label,
  query,
  onChange,
  fileField,
}: SearchProps & {
  fileField?: RefObject<HTMLInputElement | null>;
}) {
  const own = useRef<HTMLInputElement>(null);
  const input = fileField ?? own;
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
      const result = el
        .closest('details')
        ?.querySelector(fileField ? '.pa-file-item' : '.pa-minute')
        ?.getBoundingClientRect();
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
    <div className="pa-material-find">
      <Search size={16} aria-hidden />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        aria-label={label}
        placeholder={fileField ? '文件名或提问' : label}
        value={query}
        autoComplete="off"
        maxLength={120}
        onKeyDown={
          fileField
            ? (e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }
            : undefined
        }
        onChange={(e) => onChange(e.currentTarget.value)}
      />
      {query && (
        <button
          type="button"
          aria-label={fileField ? '清空文件关键词' : '清空查找'}
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}
function LocalFind({
  label,
  query,
  onChange,
  count,
  more,
  onOlder,
  complete,
}: SearchProps & {
  count: number;
  more: boolean;
  complete: boolean;
  onOlder?: () => void;
}) {
  return (
    <>
      <SearchInput label={label} query={query} onChange={onChange} />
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
  excerptDraft: RefObject<ExcerptSelection>;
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
  receipt?: PlanReceipt;
  onCheckReceipt: () => void;
  agendaCovered?: boolean;
  resume?: MaterialSearch;
  onJump: (turnId: string, hit?: FindHit, search?: MaterialSearch) => void;
  onAgenda: (id?: string) => void;
};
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
  const [filter, setFilter] = useState<{ query: string; source: FileSource } | undefined>(
    props.resume?.group === 'files' ? props.resume.filter : undefined,
  );
  const fileField = useRef<HTMLInputElement>(null);
  const findFiles = useRef<HTMLButtonElement>(null);
  const fileControls = useId();
  const filtered = useMemo(
    () => (filter ? filterMaterialFiles(files, filter.query, filter.source) : files),
    [files, filter],
  );
  function resetFiles(close = false) {
    if (close) {
      setFilter(undefined);
      findFiles.current?.focus();
    } else {
      setFilter({ query: '', source: 'all' });
      fileField.current?.focus();
    }
  }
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
  const [extractFrom, setExtractFrom] = useState<'notes' | 'pins'>();
  const [picked, setPicked] = useState(() => props.excerptDraft.current);
  const origin = useRef<HTMLButtonElement>(null);
  const amount = props.focusDrafts.get(key)?.items.length ?? 0;
  function extract(from: 'notes' | 'pins') {
    return (
      <button
        className="pa-resource-link"
        type="button"
        onClick={(e) => {
          origin.current = e.currentTarget;
          setExtractFrom(from);
        }}
      >
        {picked.size ? '继续摘记 · ' + picked.size : '整理摘记'}
      </button>
    );
  }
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
    if (!selectFrom && !extractFrom) origin.current?.focus();
  }, [selectFrom, extractFrom]);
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
    <div className="pa-resources" hidden={!!selectFrom || !!extractFrom}>
      <p>
        {conversation
          ? '文件与纪要来自已加载的 ' + turns.length + ' 轮对话。'
          : props.receipt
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
      <details
        className="pa-file-section"
        ref={props.resume?.group === 'files' ? resumeGroup : undefined}
        onToggle={(e) => {
          if (!e.currentTarget.open) setFilter(undefined);
        }}
        onKeyDown={(e) => {
          if (
            !filter ||
            e.key !== 'Escape' ||
            e.nativeEvent.isComposing ||
            (e.target as Element).closest('dialog') !== e.currentTarget.closest('dialog')
          )
            return;
          e.preventDefault();
          if (filter.query) {
            setFilter({ ...filter, query: '' });
            fileField.current?.focus();
          } else resetFiles(true);
        }}
      >
        <summary>
          <Files />
          文件<small>{files.length}</small>
          <ChevronRight />
        </summary>
        {conversation && (!!files.length || !!filter) && (
          <button
            type="button"
            ref={findFiles}
            aria-label={filter ? '收起并重置文件查找' : '查找文件'}
            aria-expanded={!!filter}
            aria-controls={fileControls}
            className="pa-file-toggle"
            onClick={() => {
              if (filter) return resetFiles(true);
              resetFiles();
              requestAnimationFrame(() => fileField.current?.focus());
            }}
          >
            {filter ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
          </button>
        )}
        <div id={fileControls} hidden={!filter}>
          {filter && (
            <>
              <div className="pa-file-filters">
                <SearchInput
                  label="查找文件名或关联提问"
                  query={filter.query}
                  fileField={fileField}
                  onChange={(query) => setFilter({ ...filter, query })}
                />
                <div className="pa-file-selection">
                  <select
                    aria-label="文件来源"
                    value={filter.source}
                    onChange={(e) =>
                      setFilter({ ...filter, source: e.currentTarget.value as FileSource })
                    }
                  >
                    <option value="all">全部来源</option>
                    {Object.entries(fileKinds).map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden size={16} />
                </div>
              </div>
              <div className="pa-file-matches">
                <small role="status">
                  匹配 {filtered.length} / {files.length} 份文件
                </small>
                {(filter.query || filter.source !== 'all') && (
                  <button className="pa-resource-link" type="button" onClick={() => resetFiles()}>
                    重置筛选
                  </button>
                )}
              </div>
              {!filtered.length && (
                <p>{allRead ? '已查至最早，没有匹配的文件。' : '已加载的文件中没有匹配。'}</p>
              )}
            </>
          )}
        </div>
        {conversation &&
          filtered.map((row) => {
            const { id, turn, file, kind, topic, createdAt, duplicate, position } = row;
            const date = Number.isFinite(Date.parse(createdAt))
              ? fileTime.format(new Date(createdAt))
              : '';
            const meta = [date, duplicate && '同名 ' + duplicate].filter(Boolean).join(' · ');
            const excerpt =
              topic.length > 48 ? topic.slice(0, 48).replace(/[\ud800-\udbff]$/u, '') + '…' : topic;
            const hit = filter && fileTextHit(row, filter.query, 'topic');
            const nameHit = filter && fileTextHit(row, filter.query, 'name');
            const origin = [fileKinds[kind], position && '附件 ' + position]
              .filter(Boolean)
              .join(' · ');
            const source = [origin, excerpt].filter(Boolean).join(' · ');
            const label = [source, meta].filter(Boolean).join('，');
            const returning =
              props.resume?.group === 'files' &&
              props.resume.id === id &&
              props.resume.turn === turn &&
              props.resume.kind === kind;
            return (
              <div className="pa-file-item" key={id}>
                <ChatFiles
                  thumbnails={false}
                  settings={settings}
                  conversation={conversation}
                  files={[file]}
                  context={{ label, meta: date || '点击预览', duplicate, nameHit }}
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
                        filter,
                        id,
                        turn,
                        kind,
                        offset: e.currentTarget.closest('dialog')?.scrollTop ?? 0,
                      })
                    }
                  >
                    <MessageSquare size={15} aria-hidden />
                    <span>
                      {hit ? (
                        <>
                          {origin} · <Passage hit={hit} />
                        </>
                      ) : (
                        source
                      )}
                    </span>
                    <ChevronRight size={15} aria-hidden />
                  </button>
                ) : (
                  <p>来源不完整，无法定位。</p>
                )}
              </div>
            );
          })}
        {!filter && !files.length && !props.failed && !props.loading && (
          <p>已加载的消息中没有文件。</p>
        )}
        {filter && props.more && !props.failed && props.available && (
          <button
            className="pa-resource-link"
            type="button"
            disabled={props.loading}
            onClick={props.onOlder}
          >
            {props.loading ? '正在读取…' : '加载更早的文件记录'}
          </button>
        )}
      </details>
      <details onToggle={(e) => show(e.currentTarget.open)}>
        <summary>
          <CalendarDays />
          日程<small>{props.receipt ? '本轮与近期' : '近期安排'}</small>
          <ChevronRight />
        </summary>
        {showCalendar && <PaMaterialAgenda {...props} />}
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
        {!minutes.length && !!picked.size && extract('notes')}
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
            {!!query.trim() && !!shown.length && (
              <small role="status">匹配 {shown.length} 条问答</small>
            )}
            {(!query.trim() || shown.length > 0 || amount > 0 || picked.size > 0) && (
              <div className="pa-material-line">
                {extract('notes')}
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
        {!!pinQuery.trim() && !!shownPins.length && (
          <small role="status">匹配 {shownPins.length} 条备忘</small>
        )}
        {!!pinned.length && (
          <div className="pa-material-line">
            {extract('pins')}
            {arrange('pins')}
          </div>
        )}
        {shownPins.map((row) => entry(row, 'pins'))}
      </details>
      {props.more && !props.failed && !inlineOlder && !filter && (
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
      {extractFrom && (
        <Suspense fallback={<p role="status">正在打开摘记…</p>}>
          <PaExcerpts
            source={extractFrom}
            matches={
              (extractFrom === 'notes' ? query : pinQuery).trim()
                ? new Set(
                    (extractFrom === 'notes' ? shown : shownPins).map(({ minute }) => minute.id),
                  )
                : undefined
            }
            turns={turns}
            pins={pins}
            backStep={props.backStep}
            picked={picked}
            change={(next) => {
              props.excerptDraft.current = next;
              setPicked(next);
            }}
            onBack={() => setExtractFrom(undefined)}
          />
        </Suspense>
      )}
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

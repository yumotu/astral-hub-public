import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Inbox, Search, X } from 'lucide-react';
import { assistantCopyText } from '../../shared/assistant-artifacts.mjs';
import {
  captureAgendaNotesLimit,
  captureDestination,
  captureProjectPath,
  captureProjectTextLimit,
  captureReceipt,
  captureRequest,
  captureTextLimit,
  captureTitleLimit,
  createCaptureInbox,
  piReplyCapture,
  type CaptureDestination,
  type CaptureEntry,
  type CaptureItem,
  type CaptureOperation,
} from '../../shared/capture-inbox.mjs';
import { useBackLayer } from './back-navigation';
import { projectLabels } from './project-finder';
import { isAgendaCapacityError, maxActiveItems } from '../../shared/agenda-capacity.mjs';
import {
  captureFilters,
  filterCaptures,
  indexCaptures,
  type CaptureFilter,
} from './capture-inbox-filter';
import './capture-inbox.css';

type Project = { id: string; name: string };
export type CaptureRequest = (
  path: string,
  signal: AbortSignal,
  body?: Record<string, string | undefined>,
) => Promise<unknown>;
type Props = {
  server: string;
  owner: string;
  incoming: CaptureEntry[];
  clearIncoming: (id: string) => void;
  request: CaptureRequest;
  agendaChanged?: () => void;
  onOpenAgenda?: (id?: string) => void;
  onOpenExplore?: (source: Pick<CaptureItem, 'text' | 'truncated'>) => void;
  onOpenProject?: (target: Extract<CaptureDestination, { kind: 'project' }>) => void;
  children?: ReactNode;
};
type PiReply = { conversation: string; turn: string; text: string };
const InboxControls = createContext<{
  open: boolean; hasNew: boolean; show: () => void; preview: (reply: PiReply) => void;
} | null>(
  null,
);

export function usePiReplyPreview() {
  return useContext(InboxControls)?.preview;
}

// Both conversation surfaces must use native IDs for the same local receipt.
export function PiReplyCaptureAction({
  conversation, turn, text, className = 'message-action',
}: PiReply & { className?: string }) {
  const preview = usePiReplyPreview();
  if (!preview || !text?.trim()) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label="将回复保存到待整理"
      aria-haspopup="dialog"
      onClick={() => preview({ conversation, turn, text: assistantCopyText(text) })}
    >
      <Inbox size={14} aria-hidden="true" />
      <span>待整理</span>
    </button>
  );
}

export function CaptureInboxButton() {
  const controls = useContext(InboxControls);
  if (!controls) return null;
  return (
    <button
      type="button"
      className="capture-inbox-trigger"
      title="待整理"
      aria-label="待整理"
      aria-haspopup="dialog"
      aria-expanded={controls.open}
      onClick={controls.show}
    >
      <Inbox size={16} aria-hidden="true" className="capture-inbox-icon" />
      <span className="capture-inbox-label">待整理</span>
      {controls.hasNew && <span className="capture-inbox-indicator" aria-hidden="true" />}
    </button>
  );
}

const sourceLabel = { share: '系统分享', selection: '划词', link: '链接' };
const operationLabel = { project: '写入项目', agenda: '创建日程提醒' };
const failure = (cause: unknown) =>
  cause instanceof Error ? cause.message : '操作未完成，请重试。';
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';
const isProject = (value: unknown): value is Project =>
  isObject(value) &&
  typeof value.id === 'string' &&
  !!value.id &&
  typeof value.name === 'string' &&
  !!value.name;
const suggestedTitle = (text: string) =>
  text
    .trim()
    .split(/\r?\n/, 1)[0]
    .slice(0, captureTitleLimit)
    .replace(/[\uD800-\uDBFF]$/u, '');

export function CaptureInbox({
  server,
  owner,
  incoming,
  clearIncoming,
  request,
  agendaChanged,
  onOpenAgenda,
  onOpenExplore,
  onOpenProject,
  children,
}: Props) {
  const store = useRef(createCaptureInbox(localStorage, server, owner)).current;
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const submit = useRef<AbortController | null>(null);
  const directory = useRef<AbortController | null>(null);
  const alive = useRef(false);
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<PiReply | null>(null);
  const [savingReply, setSavingReply] = useState(false);
  const [replyError, setReplyError] = useState('');
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [storageError, setStorageError] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CaptureFilter>('all');
  const [sendingId, setSendingId] = useState('');
  const [outcomeId, setOutcomeId] = useState('');
  const [capacityIds, setCapacityIds] = useState<Set<string>>(() => new Set());
  const busy = !!sendingId;
  const search = useRef<HTMLInputElement>(null);
  const firstIncoming = useRef<HTMLElement>(null);
  const firstRetained = useRef<HTMLElement>(null);
  const [removeId, setRemoveId] = useState('');
  const [form, setForm] = useState<{
    id: string; kind: CaptureOperation['kind']; projectId?: string;
  } | null>(null);
  // Keep edits only for this signed-in workspace. Closing the dialog, filtering
  // or temporarily editing another item must not drop an unsent form.
  const drafts = useRef(new Map<string, Record<string, string>>());
  function dropDrafts(id: string) {
    drafts.current.delete(id + ':project');
    drafts.current.delete(id + ':agenda');
  }
  const [projects, setProjects] = useState<Project[] | null>(null);
  const labels = useMemo(() => projectLabels(projects ?? []), [projects]);
  const [loading, setLoading] = useState(false);
  const selectedProject = form?.kind === 'project' && !loading
    ? projects?.find((project) => project.id === form.projectId)
    : undefined;

  function reload() {
    try {
      const next = store.read();
      const editable = new Set(next.filter((item) => !item.operation).map((item) => item.id));
      for (const key of drafts.current.keys())
        if (!editable.has(key.split(':')[0])) drafts.current.delete(key);
      setItems(next);
      setStorageError('');
    } catch {
      setItems([]);
      setStorageError('本机待整理记录无法读取。');
    }
  }
  useEffect(() => {
    alive.current = true;
    reload();
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === store.key) reload();
    };
    const connectivity = () => setOnline(navigator.onLine);
    window.addEventListener('storage', sync);
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    return () => {
      alive.current = false;
      submit.current?.abort();
      directory.current?.abort();
      window.removeEventListener('storage', sync);
      window.removeEventListener('online', connectivity);
      window.removeEventListener('offline', connectivity);
    };
  }, [store]);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);
  function changeFilter(text: string, status: CaptureFilter) {
    setQuery(text);
    setFilter(status);
    setOutcomeId('');
  }
  function closeInbox() {
    if (savingReply) return;
    setReply(null);
    setOpen(false);
    changeFilter('', 'all');
  }
  function openInbox() {
    if (form?.kind === 'project' && !submit.current) void loadProjects();
    setOpen(true);
  }
  function preview(reply: PiReply) {
    setReply(reply);
    setReplyError('');
    setOpen(true);
  }
  async function saveReply() {
    if (!reply || savingReply) return;
    setSavingReply(true);
    setReplyError('');
    try {
      const entry = await piReplyCapture(reply.conversation, reply.turn, reply.text);
      if (!alive.current) return;
      const saved = await store.save(entry);
      if (!alive.current) return;
      if (!saved) throw new Error('该记录已移除。');
      setReply(null);
      setNotice(saved.id === entry.id ? '已保存到本机待整理。' : '这段回复已在待整理中。');
      setOutcomeId(saved.id);
      reload();
      openInbox();
      closeButton.current?.focus();
    } catch {
      if (alive.current) setReplyError('无法保存到本机，摘录仍在，可重试。');
    } finally {
      if (alive.current) setSavingReply(false);
    }
  }
  useBackLayer(open, closeInbox, 110);

  // The parent keys this inbox by server and account. Search lives only in the open dialog.
  const index = useMemo(() => indexCaptures(open ? items : []), [items, open]);
  const { rows, matches, pending, active } = filterCaptures(
    index, query, filter, new Set([form?.id || '', removeId, sendingId, outcomeId]),
  );
  const retainedId = rows.find((row) => row.retained)?.item.id;

  function resetFilters() {
    changeFilter('', 'all');
    search.current?.focus();
    search.current?.scrollIntoView({ block: 'nearest' });
  }

  async function save(entry: CaptureEntry) {
    setNotice('');
    setError('');
    try {
      const result = await store.save(entry);
      if (!alive.current) return;
      setOutcomeId(result ? entry.id : '');
      clearIncoming(entry.id);
      reload();
      setNotice(result ? '已保存到本机待整理。' : '该分享已在此设备上移除。');
    } catch {
      if (alive.current) setError('无法保存到本机，原文仍在，可重试。');
    }
  }
  async function loadProjects() {
    directory.current?.abort();
    const controller = new AbortController();
    directory.current = controller;
    setProjects(null);
    setLoading(true);
    setError('');
    try {
      const result = await request(captureProjectPath, controller.signal);
      if (!isObject(result) || !Array.isArray(result.projects) || !result.projects.every(isProject))
        throw new Error('项目列表无法识别，请重试。');
      if (!controller.signal.aborted) setProjects(result.projects);
    } catch (cause) {
      if (!controller.signal.aborted) setError(failure(cause));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  function choose(item: CaptureItem, kind: CaptureOperation['kind']) {
    setForm({ id: item.id, kind, projectId: drafts.current.get(item.id + ':' + kind)?.projectId });
    setError('');
    setNotice('');
    if (kind === 'project') void loadProjects();
  }
  async function send(item: CaptureItem, operation: CaptureOperation) {
    if (submit.current) return;
    if (!navigator.onLine) {
      setNotice('');
      setError(item.operation ? '当前离线，联网后可重试原请求。' : '尚未提交，联网后可继续编辑并确认。');
      return;
    }
    const controller = new AbortController();
    submit.current = controller;
    setSendingId(item.id);
    setCapacityIds(current => {
      if (!current.has(item.id)) return current;
      const next = new Set(current);
      next.delete(item.id);
      return next;
    });
    setNotice('');
    setError('');
    async function deliver() {
      if (controller.signal.aborted) return;
      // Persist the exact payload before making a request. A lost response, process
      // restart or account switch can only replay this original operation.
      const prepared = await store.prepare(item.id, operation, item);
      if (controller.signal.aborted) return;
      dropDrafts(item.id);
      setForm((current) => current?.id === item.id ? null : current);
      setRemoveId((current) => current === item.id ? '' : current);
      reload();
      if (prepared.receipt) return;
      if (!navigator.onLine) throw new Error('当前离线，联网后可重试原请求。');
      const { path, body } = captureRequest(prepared);
      let receipt: string;
      let archived = false;
      try {
        const result = await request(path, controller.signal, body);
        receipt = captureReceipt(prepared, result);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (await store.recoverProject(prepared, cause)) {
          if (!controller.signal.aborted) reload();
          return;
        }
        if (operation.kind !== 'agenda' ||
            !isObject(cause) || cause.status !== 409) throw cause;
        if (isAgendaCapacityError(cause)) {
          // Other tabs can have the same submission in flight. Preserve the
          // original operation and let the user free a slot before retrying.
          setCapacityIds(current => new Set(current).add(item.id));
          return;
        }
        // The legacy endpoint still rejects archived IDs. Resolve only if
        // the original create is confirmed, without creating a new event.
        const check = await request(path + '/creation-receipt', controller.signal, body)
          .catch(() => null);
        if (!isObject(check) || !isObject(check.receipt) ||
            check.receipt.status !== 'archived' || check.receipt.id !== item.id) throw cause;
        receipt = item.id;
        archived = true;
      }
      if (controller.signal.aborted) return;
      await store.complete(item.id, receipt, archived, prepared);
      if (controller.signal.aborted) return;
      if (operation.kind === 'agenda') {
        if (!archived) agendaChanged?.();
      }
      else window.dispatchEvent(new Event('astral:project-capture-changed'));
      reload();
      setNotice(archived ? '原日程已归档，未重新创建。'
        : operation.kind === 'project' ? '已写入项目。' : '已创建日程提醒。');
    }
    try {
      await store.deliver(item.id, controller.signal, deliver);
    } catch (cause) {
      if (!controller.signal.aborted) {
        reload();
        setError(failure(cause));
      }
    } finally {
      if (submit.current === controller) submit.current = null;
      if (!controller.signal.aborted) {
        setSendingId('');
        setOutcomeId(item.id);
      }
    }
  }
  function confirm(
    event: FormEvent<HTMLFormElement>,
    item: CaptureItem,
    kind: CaptureOperation['kind'],
  ) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const title = String(fields.get('title') ?? '');
    const projectId = String(fields.get('projectId') ?? '');
    if (kind === 'project' && (item.id !== form?.id || selectedProject?.id !== projectId ||
        drafts.current.get(item.id + ':project')?.projectId !== projectId)) {
      setError('请重新选择目标项目。');
      return;
    }
    void send(
      item,
      kind === 'project'
        ? {
            kind,
            title,
            projectId,
          }
        : {
            kind,
            title,
            date: String(fields.get('date') ?? ''),
            time: String(fields.get('time') ?? ''),
          },
    );
  }
  async function remove(id: string) {
    try {
      await store.dismiss(id);
      if (!alive.current) return;
      setRemoveId((current) => current === id ? '' : current);
      setForm((current) => current?.id === id ? null : current);
      setError('');
      setNotice('已从本机移除。');
      reload();
    } catch (cause) {
      if (alive.current) setError(failure(cause));
    }
  }

  const hasNew = incoming.length > 0 || items.some((item) => !item.receipt);
  return (
    <InboxControls.Provider value={{ open, hasNew, show: openInbox, preview }}>
      {children ?? <CaptureInboxButton />}
      {createPortal(
        <dialog
          ref={dialog}
          className="capture-inbox"
          data-many={items.length > 2 || undefined}
          aria-label="待整理"
          onCancel={(event) => {
            event.preventDefault();
            closeInbox();
          }}
        >
          {open && (
            <>
              <header className="capture-inbox-heading">
                <h2>待整理</h2>
                {!reply && incoming.length > 0 && (
                  <button type="button" onClick={() => firstIncoming.current?.focus()}>
                    待保存 {incoming.length}
                  </button>
                )}
                {!reply && active && (
                  <button type="button" onClick={resetFilters}>返回全部</button>
                )}
                <button ref={closeButton} type="button" aria-label="关闭待整理" onClick={closeInbox}>
                  <X size={18} aria-hidden="true" />
                </button>
              </header>
              {!online && <p role="status">当前离线，可继续保存到本机。</p>}
              {reply && (
                <section className="capture-inbox-form">
                  <label>
                    Pi 回复摘录
                    <textarea
                      value={reply.text}
                      readOnly={savingReply}
                      onChange={(e) => setReply({ ...reply, text: e.target.value })}
                      rows={7}
                      aria-describedby="pi-reply-limit"
                    />
                  </label>
                  <p id="pi-reply-limit">
                    {reply.text.length > captureTextLimit
                      ? `请把摘录精简至 ${captureTextLimit} 字以内，原回复会完整保留。`
                      : '仅保存到本机，编辑摘录不会修改原回复。'}
                  </p>
                  {replyError && <p role="alert">{replyError}</p>}
                  <div className="capture-inbox-actions">
                    <button type="button" disabled={savingReply} onClick={closeInbox}>取消</button>
                    <button
                      className="capture-inbox-primary"
                      type="button"
                      disabled={savingReply || !reply.text.trim() || reply.text.length > captureTextLimit}
                      onClick={() => void saveReply()}
                    >
                      保存到待整理
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
          {open && !reply && (
            <>
              {storageError && <p role="alert">{storageError}</p>}
              {error && <p role="alert">{error}</p>}
              {notice && <p role="status">{notice}</p>}
              {incoming.map((entry, position) => (
                <section
                  key={entry.id}
                  ref={position === 0 ? firstIncoming : undefined}
                  tabIndex={-1}
                  className="capture-inbox-card"
                  aria-label="刚带入的内容"
                >
                  <h3>{sourceLabel[entry.source]} · 待保存</h3>
                  <p className="capture-inbox-text">{entry.text}</p>
                  {entry.truncated && <p>原文带入时已截断，保存后可查看已收到的部分。</p>}
                  <button
                    type="button"
                    className="capture-inbox-primary"
                    onClick={() => void save(entry)}
                  >
                    保存到待整理
                  </button>
                </section>
              ))}
              {!items.length && !incoming.length && !storageError && (
                <p className="capture-inbox-empty">本机暂无待整理内容。从系统分享或划词带入文字后，可在这里保存。</p>
              )}
              {(items.length > 0 || active) && (
                <div className="capture-inbox-filters">
                  <div className="capture-inbox-search">
                    <Search size={16} aria-hidden="true" />
                    <input
                      ref={search}
                      type="search"
                      aria-label="搜索已保存的内容"
                      placeholder="搜索原文或标题"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={query}
                      onChange={(event) => changeFilter(event.target.value, filter)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          event.stopPropagation();
                          changeFilter('', filter);
                        }
                      }}
                    />
                    {query && (
                      <button
                        type="button"
                        aria-label="清除搜索"
                        onClick={() => {
                          changeFilter('', filter);
                          search.current?.focus();
                        }}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className="capture-inbox-states" role="group" aria-label="整理状态">
                    {captureFilters.map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={value === filter}
                        onClick={() => changeFilter(query, value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="capture-inbox-counts">
                    <p role="status">
                      {active ? `匹配 ${matches} / ${items.length} 条` : `已保存 ${items.length} 条`}
                      {pending > 0 && ` · 共 ${pending} 条待核对`}
                    </p>
                    {retainedId && (
                      <button type="button" onClick={() => firstRetained.current?.focus()}>
                        查看保留项 ({rows.length - matches})
                      </button>
                    )}
                  </div>
                </div>
              )}
              {active && !rows.length && !storageError && items.length > 0 && (
                <p className="capture-inbox-empty">没有匹配的记录。可更换关键词或返回全部。</p>
              )}
              {rows.map(({ item, retained }) => {
                const editing = form?.id === item.id ? form.kind : null;
                const draftKey = item.id + ':' + editing;
                const draft = drafts.current.get(draftKey);
                const complete = !!item.receipt;
                const staged = item.operation;
                const target = captureDestination(item);
                const view = target?.kind === 'agenda' && onOpenAgenda
                  ? () => onOpenAgenda(target.id)
                  : target?.kind === 'project' && onOpenProject
                    ? () => onOpenProject(target) : null;
                return (
                  <article
                    key={item.id}
                    ref={item.id === retainedId ? firstRetained : undefined}
                    tabIndex={retained ? -1 : undefined}
                    className="capture-inbox-card"
                    data-state={complete ? 'complete' : staged ? 'pending' : undefined}
                  >
                    <h3>
                      {item.piReply ? 'Pi 回复' : sourceLabel[item.source]} ·{' '}
                      {complete ? '已完成' : staged && capacityIds.has(item.id) ? '日程已满'
                        : staged ? '待确认提交结果' : '本机已保存'}
                    </h3>
                    {retained && (
                      <p className="capture-inbox-kept">
                        {sendingId === item.id ? '提交中' : editing ? '编辑中'
                          : removeId === item.id ? '待确认移除' : '刚刚更新'}
                        {' · 暂不受筛选影响'}
                      </p>
                    )}
                    <p className="capture-inbox-text">{item.text}</p>
                    {complete ? (
                      <>
                        <p>{item.archived ? '原日程已归档' : staged?.kind === 'agenda' ? '已创建日程提醒' : '已写入项目'}</p>
                        {staged && staged.title !== suggestedTitle(item.text) && <p>{staged.title}</p>}
                      </>
                    ) : staged ? (
                      <div className="capture-inbox-actions">
                        <span>
                          {staged.title} · {operationLabel[staged.kind]}
                          {staged.kind === 'agenda' && ' · ' + staged.date + ' ' + staged.time}
                        </span>
                        {staged.kind === 'agenda' && capacityIds.has(item.id) && (
                          <>
                            <span role="alert">上次提交时已达 {maxActiveItems} 条上限。请先归档一条事项，再回到待整理重试。</span>
                            {onOpenAgenda && <button type="button" disabled={!online || busy} onClick={() => {
                              dialog.current?.close();
                              closeInbox();
                              onOpenAgenda();
                            }}>整理日程</button>}
                          </>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void send(item, staged)}
                        >
                          {sendingId === item.id ? '提交中…' : '重试原请求'}
                        </button>
                      </div>
                    ) : (
                      <>
                        {item.rejected && <p role="status">原项目不可用，已确认未写入。可重新选择项目或其他去向。</p>}
                        <div className="capture-inbox-actions capture-inbox-destinations">
                          <button
                            type="button"
                            disabled={
                              busy || item.truncated || item.text.length > captureProjectTextLimit
                            }
                            onClick={() => choose(item, 'project')}
                          >
                            写入项目
                          </button>
                          <button
                            type="button"
                            disabled={
                              busy || item.truncated || item.text.length > captureAgendaNotesLimit
                            }
                            onClick={() => choose(item, 'agenda')}
                          >
                            转成提醒
                          </button>
                          {onOpenExplore && (
                            <button
                              type="button"
                              disabled={busy || item.truncated || !online}
                              onClick={() => {
                                dialog.current?.close();
                                closeInbox();
                                onOpenExplore({ text: item.text, truncated: item.truncated });
                              }}
                            >
                              带到探索
                            </button>
                          )}
                        </div>
                        {!online && onOpenExplore && !item.truncated && <p>联网后可带到探索，确认导入前只保留在本机。</p>}
                        {item.truncated ? (
                          <p>原文未完整带入，请分段重新分享后再提交。</p>
                        ) : (
                          item.text.length > captureAgendaNotesLimit && (
                            <p>
                              {item.text.length > captureProjectTextLimit
                                ? '项目条目最多 4000 字符，'
                                : ''}
                              日程备注最多 2000 字符。可分段重新分享。
                            </p>
                          )
                        )}
                        {editing && (
                          <form
                            key={editing}
                            className="capture-inbox-form"
                            onChange={(event) => {
                              const field = event.target;
                              if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement)
                                drafts.current.set(draftKey, { ...drafts.current.get(draftKey), [field.name]: field.value });
                            }}
                            onSubmit={(event) => confirm(event, item, editing)}
                          >
                            {editing === 'project' && (
                              <>
                                {loading ? (
                                  <p role="status">正在读取项目…</p>
                                ) : projects?.length ? (
                                  <label>
                                    目标项目
                                    <select
                                      name="projectId"
                                      required
                                      value={selectedProject?.id ?? ''}
                                      onChange={(event) => {
                                        setForm({ id: item.id, kind: 'project', projectId: event.target.value });
                                        setError('');
                                      }}
                                    >
                                      <option value="" disabled>
                                        请选择项目
                                      </option>
                                      {projects.map((project) => (
                                        <option key={project.id} value={project.id}>
                                          {labels.get(project.id)}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                ) : (
                                  <div>
                                    <p>
                                      {projects ? '当前账号暂无可选项目。' : '项目列表未加载。'}
                                    </p>
                                    <button type="button" onClick={() => void loadProjects()}>
                                      重试加载项目
                                    </button>
                                  </div>
                                )}
                                {projects && form?.projectId && !selectedProject && (
                                  <p role="status">原项目已不可用，请选择其他项目后再确认。</p>
                                )}
                                {selectedProject && labels.get(selectedProject.id) !== selectedProject.name &&
                                  <p role="status">将写入「{labels.get(selectedProject.id)}」</p>}
                              </>
                            )}
                            <label>
                              标题
                              <input
                                name="title"
                                maxLength={captureTitleLimit}
                                required
                                defaultValue={draft?.title ?? item.rejected?.title ?? suggestedTitle(item.text)}
                              />
                            </label>
                            {editing === 'agenda' && (
                              <>
                                <label>
                                  日期
                                  <input name="date" type="date" defaultValue={draft?.date} required />
                                </label>
                                <label>
                                  时间
                                  <input name="time" type="time" defaultValue={draft?.time} required />
                                </label>
                                <p>创建带时间的日程，沿用此设备已设置的提醒权限。</p>
                              </>
                            )}
                            <div className="capture-inbox-actions">
                              <button
                                type="submit"
                                className="capture-inbox-primary"
                                disabled={busy || (editing === 'project' && !selectedProject)}
                              >
                                {editing === 'project' ? '确认写入项目' : '确认创建提醒'}
                              </button>
                              <button type="button" onClick={() => {
                                drafts.current.delete(draftKey);
                                setForm(null);
                              }}>
                                取消
                              </button>
                            </div>
                          </form>
                        )}
                      </>
                    )}
                    {(!staged || complete) &&
                      (removeId === item.id ? (
                        <div className="capture-inbox-actions">
                          <span>从本机移除这条内容{complete ? '，保留服务器记录' : ''}。</span>
                          <button type="button" onClick={() => void remove(item.id)}>
                            确认移除
                          </button>
                          <button type="button" onClick={() => setRemoveId('')}>
                            取消移除
                          </button>
                        </div>
                      ) : (
                        <div className="capture-inbox-actions">
                          {view && (
                            <button type="button" disabled={!online || busy} onClick={() => {
                              dialog.current?.close();
                              closeInbox();
                              view();
                            }}>
                              {target?.kind === 'agenda' ? '查看日程' : '查看项目记录'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="capture-inbox-remove"
                            onClick={() => setRemoveId(item.id)}
                          >
                            从本机移除
                          </button>
                        </div>
                      ))}
                  </article>
                );
              })}
            </>
          )}
        </dialog>,
        document.body,
      )}
    </InboxControls.Provider>
  );
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { ArrowLeft, Check, ChevronRight, FileText, FolderPlus, Plus, Search, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { api } from './data';
import { loadSession, serverIdentity } from './session';
import { projectProgressCreate } from '../../shared/project-progress.mjs';
import type { Settings } from './types';
import { ProjectBrief } from './ProjectBrief';
import { captureFinder, findProjects, projectLabels } from './project-finder';
import { projectActions, statuses } from './project-brief';
import './project-progress.css';

const endpoint = '/assistant/project-progress';
const limits = { title: 160, notes: 600, identity: 128, stages: 24, evidence: 6 };

type EvidenceInput = { label: string; reference: string; version: string; commit: string };
type StageInput = {
  id: string;
  title: string;
  status: keyof typeof statuses;
  blocker: string;
  nextStep: string;
  evidence: EvidenceInput[];
};
type Stage = Omit<StageInput, 'evidence'> & {
  evidence: (EvidenceInput & { matchesCurrent: boolean })[];
  verification: 'matched' | 'unverified';
  confirmation: null | { at: string; version: string; commit: string; matchesCurrent: boolean };
};
type Project = {
  id: string;
  name: string;
  source: 'manual' | 'existing';
  configured: boolean;
  revision: number;
  version: string;
  commit: string;
  nextStep: string;
  stages: Stage[];
  captureCount: number;
  briefStale?: boolean;
};
type Draft = Pick<Project, 'revision' | 'version' | 'commit' | 'nextStep'> & { stages: StageInput[] };
type Editor = { draft: Draft; conflict: boolean };

// Owned by one signed-in workbench, not by the transient overview panel.
// Only the editor subscribes, so typing need not render the entire workbench.
export function createProjectEditors() {
  let entries = new Map<string, Editor>();
  const listeners = new Set<() => void>();
  return {
    entries: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setEditor(id: string, value: Editor | null, expected?: Draft) {
      // A save from a previous mount must not clear a newer edit.
      if (expected && entries.get(id)?.draft !== expected) return;
      entries = new Map(entries);
      if (value) entries.set(id, value);
      else entries.delete(id);
      for (const notify of listeners) notify();
    },
  };
}
type Capture = { id: string; captureId: string; projectId: string; title: string; text: string; createdAt: string };
export type CaptureDestination = Pick<Capture, 'projectId' | 'captureId' | 'id'>;
type Receipt = { request: CaptureDestination } & ({ item: Capture } | { error: string });
type ProgressProps = {
  editorStore?: ReturnType<typeof createProjectEditors>;
  refreshId?: number;
  settings: Settings;
  compactFirstScreen: boolean;
  destination?: CaptureDestination;
  onCloseDestination: () => void;
};
type CapturePage = { items: Capture[]; nextCursor: string | null };
type Creation = { requestId: string; name: string };

// A reload in this tab may happen after the POST committed but before its response.
// Never put credentials in the key, and never send anything on mount.
function creationKey(account: Settings) {
  const session = loadSession(account);
  return session && session.token === account.sessionToken && session.user.id
    ? 'astral.project.pending:' + JSON.stringify([serverIdentity(account), session.user.id]) : '';
}

function readCreation(key: string): Creation | null {
  try {
    const saved = key && sessionStorage.getItem(key);
    if (saved) {
      const parsed = projectProgressCreate.safeParse(JSON.parse(saved));
      if (parsed.success && parsed.data.requestId)
        return { name: parsed.data.name, requestId: parsed.data.requestId };
    }
  } catch { /* The current form can still retry with its in-memory ID. */ }
  return null;
}
type Screen = 'find' | 'details' | 'brief' | 'create' | 'edit' | 'confirm' | 'captures';

const projectPath = (id: string) => `${endpoint}/projects/${encodeURIComponent(id)}`;
const emptyEvidence: EvidenceInput = { label: '', reference: '', version: '', commit: '' };

function makeDraft({ revision, version, commit, nextStep, stages }: Project): Draft {
  return {
    revision, version, commit, nextStep,
    stages: stages.map(({ id, title, status, blocker, nextStep, evidence }) => ({
      id, title, status, blocker, nextStep,
      evidence: evidence.map(({ label, reference, version, commit }) => ({ label, reference, version, commit })),
    })),
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '项目进度请求失败，请重试。';
}

function displayDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN');
}

function Identity({ version, commit }: { version: string; commit: string }) {
  return <span className="project-progress-identity">
    <span>版本 <b>{version || '未填写'}</b></span>
    <span>提交 <code>{commit || '未填写'}</code></span>
  </span>;
}

function StageEvidence({ stage }: { stage: Stage }) {
  return <div className="project-progress-evidence">
    <strong>证据 · {stage.verification === 'matched' ? '版本与提交匹配' : '未核验'}</strong>
    {stage.evidence.length ? <ul>{stage.evidence.map((item, index) => <li key={index}>
      <b>{item.label}</b>
      <span>{item.matchesCurrent ? '匹配当前' : '未核验（未匹配当前版本与提交）'}</span>
      <code>{item.reference}</code>
      <Identity {...item} />
    </li>)}</ul> : <p>暂无证据</p>}
  </div>;
}

function ProjectDetails({ project, onEdit, onConfirm, onCaptures, onBrief, readOnly = false, split = false, promoted = false }: {
  project: Project;
  onEdit?: (event: MouseEvent<HTMLButtonElement>) => void;
  onConfirm?: (event: MouseEvent<HTMLButtonElement>, stageId: string) => void;
  onCaptures?: (event: MouseEvent<HTMLButtonElement>) => void;
  onBrief?: (event: MouseEvent<HTMLButtonElement>) => void;
  readOnly?: boolean;
  split?: boolean;
  promoted?: boolean;
}) {
  const nextStep = <div className="project-progress-next project-progress-detail-next">
    <strong>下一步</strong>
    <p>{project.nextStep || '还没有填写下一步。'}</p>
  </div>;

  return <div className={`project-progress-details${split ? ' project-progress-details-split' : ''}`}>
    <header className="project-progress-detail-heading">
      <div>
        {!promoted && <h3>{project.name}</h3>}
        <Identity {...project} />
      </div>
      {!readOnly && <div className="project-progress-actions">
        {onBrief && <button type="button" className="secondary" data-progress-action="brief" onClick={onBrief}>
          <FileText size={16} aria-hidden="true" />进展摘要
        </button>}
        <button type="button" className="secondary" data-progress-action="captures" onClick={onCaptures}>捕获内容（{project.captureCount}）</button>
        <button type="button" className="secondary" data-progress-action="edit" onClick={onEdit}>{project.configured ? '编辑进度' : '维护进度'}</button>
      </div>}
    </header>
    {!split && nextStep}
    <section className="project-progress-stage-column" aria-label={split ? '阶段与人工确认' : '阶段与证据'}>
      <h4 className="project-progress-stages-title">{split ? '阶段与人工确认' : '阶段与证据'}</h4>
      {project.stages.length ? <ol className="project-progress-stages">
        {project.stages.map(stage => <li key={stage.id}>
          <div className="project-progress-stage-heading">
            <h4>{stage.title}</h4>
            <span className="project-progress-status" data-status={stage.status}>{statuses[stage.status]}</span>
          </div>
          {stage.blocker && <p><strong>阻塞依赖</strong> {stage.blocker}</p>}
          {stage.nextStep && <p><strong>阶段下一步</strong> {stage.nextStep}</p>}
          {!split && <StageEvidence stage={stage} />}
          <div className="project-progress-confirmation">
            <div>
              <strong>{stage.confirmation?.matchesCurrent ? '已人工确认' : stage.confirmation ? '有历史确认 · 当前待确认' : '待人工确认'}</strong>
              {stage.confirmation && <div>
                <small>{displayDate(stage.confirmation.at)}</small>
                <Identity {...stage.confirmation} />
              </div>}
            </div>
            {!readOnly && !stage.confirmation?.matchesCurrent &&
              <button type="button" className="secondary" data-progress-action={`confirm:${stage.id}`}
                onClick={event => onConfirm?.(event, stage.id)} aria-label={`确认阶段 ${stage.title}`}>确认阶段</button>}
          </div>
        </li>)}
      </ol> : <p className="project-progress-muted">{project.configured ? '暂无阶段。' : '选择维护进度后，可记录已有项目的阶段和证据。'}</p>}
    </section>
    {split && <aside className="project-progress-evidence-column" aria-label={promoted ? '验收证据' : '验收证据与下一步'}>
      {!promoted && nextStep}
      <h4 className="project-progress-stages-title">验收证据</h4>
      {project.stages.length ? <ul className="project-progress-stages">
        {project.stages.map(stage => <li key={stage.id}>
          <h4>{stage.title}</h4>
          <StageEvidence stage={stage} />
        </li>)}
      </ul> : <p className="project-progress-muted">暂无证据。</p>}
    </aside>}
  </div>;
}

const nextStepField = 'project-progress-edit-next-step';
const stageField = (id: string, field: 'blocker' | 'next-step') => `project-progress-edit-${field}-${id}`;

function ProjectFirstScreen({ project, onEdit }: {
  project: Project;
  onEdit: (event: MouseEvent<HTMLButtonElement>, field: string) => void;
}) {
  const actions = projectActions(project.stages);
  const blocked = actions.blocked.find(stage => stage.blocker);
  const planned = actions.planned[0];
  const action = project.nextStep
    ? { text: project.nextStep, field: nextStepField, blocked: false }
    : blocked
      ? { text: blocked.blocker, field: stageField(blocked.id, 'blocker'), blocked: true }
      : planned && { text: planned.nextStep, field: stageField(planned.id, 'next-step'), blocked: false };

  return <div className="project-progress-first-screen">
    <h3>{project.name}</h3>
    <section className="project-progress-next project-progress-first-action" aria-label="项目下一步" data-blocked={action?.blocked || undefined}>
      <strong>{action?.blocked ? '当前阻塞' : '下一步'}</strong>
      <p>{action?.text || '暂无下一步或阻塞。'}</p>
      {action && <button type="button" className="secondary" onClick={event => onEdit(event, action.field)}>
        {action.blocked ? '处理阻塞' : '编辑下一步'}
      </button>}
    </section>
  </div>;
}

function DraftFields({ draft, onChange }: { draft: Draft; onChange: (draft: Draft) => void }) {
  function updateStage(index: number, changes: Partial<StageInput>) {
    onChange({ ...draft, stages: draft.stages.map((stage, i) => i === index ? { ...stage, ...changes } : stage) });
  }
  return <>
    <div className="project-progress-form-grid">
      <label>当前版本<input value={draft.version} maxLength={limits.identity} onChange={event => onChange({ ...draft, version: event.target.value })} /></label>
      <label>当前提交<input value={draft.commit} maxLength={limits.identity} onChange={event => onChange({ ...draft, commit: event.target.value })} /></label>
    </div>
    <label>项目下一步<textarea id={nextStepField} rows={2} value={draft.nextStep} maxLength={limits.notes} onChange={event => onChange({ ...draft, nextStep: event.target.value })} /></label>
    {draft.stages.map((stage, index) => <fieldset className="project-progress-form-stage" key={stage.id}>
      <legend>阶段 {index + 1}</legend>
      <div className="project-progress-form-grid">
        <label>阶段标题<input required pattern=".*\S.*" maxLength={limits.title} value={stage.title} onChange={event => updateStage(index, { title: event.target.value })} /></label>
        <label>运行状态<select value={stage.status} onChange={event => updateStage(index, { status: event.target.value as StageInput['status'] })}>
          {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
        <label>阻塞依赖<textarea id={stageField(stage.id, 'blocker')} rows={2} maxLength={limits.notes} value={stage.blocker} onChange={event => updateStage(index, { blocker: event.target.value })} /></label>
        <label>阶段下一步<textarea id={stageField(stage.id, 'next-step')} rows={2} maxLength={limits.notes} value={stage.nextStep} onChange={event => updateStage(index, { nextStep: event.target.value })} /></label>
      {stage.evidence.map((item, evidenceIndex) => {
        const fields = [
          ['label', '证据名称', limits.title], ['reference', '证据引用', limits.notes],
          ['version', '证据版本', limits.identity], ['commit', '证据提交', limits.identity],
        ] as const;
        return <fieldset className="project-progress-form-evidence" key={evidenceIndex}>
          <legend>证据 {evidenceIndex + 1}</legend>
          <div className="project-progress-form-grid">
            {fields.map(([key, label, length]) => <label key={key}>{label}
              <input required={key === 'label' || key === 'reference'}
                pattern={key === 'label' || key === 'reference' ? '.*\\S.*' : undefined}
                maxLength={length} value={item[key]}
                onChange={event => updateStage(index, { evidence: stage.evidence.map((current, i) =>
                  i === evidenceIndex ? { ...current, [key]: event.target.value } : current) })} />
            </label>)}
          </div>
          <button type="button" className="secondary" onClick={() => updateStage(index, {
            evidence: stage.evidence.filter((_, i) => i !== evidenceIndex),
          })}>移除此证据</button>
        </fieldset>;
      })}
      <div className="project-progress-actions">
        <button type="button" className="secondary" disabled={stage.evidence.length >= limits.evidence}
          onClick={() => updateStage(index, { evidence: [...stage.evidence, { ...emptyEvidence }] })}><Plus size={15} />添加证据</button>
        <button type="button" className="secondary" onClick={() => onChange({
          ...draft, stages: draft.stages.filter((item) => item.id !== stage.id),
        })}>移除此阶段</button>
      </div>
    </fieldset>)}
    <button type="button" className="secondary" disabled={draft.stages.length >= limits.stages}
      onClick={() => onChange({ ...draft, stages: [...draft.stages, {
        id: crypto.randomUUID(), title: '', status: 'pending', blocker: '', nextStep: '', evidence: [],
      }] })}><Plus size={15} />添加阶段</button>
  </>;
}

function ProjectFinder({ projects, activeId, loading, onSelect }: {
  projects: Project[];
  activeId?: string;
  loading: boolean;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const results = findProjects(projects, query);
  const stale = projects.some(item => item.briefStale);

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [query]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || !list.current) return;
    const inField = event.target === input.current;
    const buttons = [...list.current.querySelectorAll('button')];
    const index = buttons.findIndex(button => button === event.target);
    if (!inField && index < 0) return;
    let next: HTMLElement | null | undefined;
    if (event.key === 'ArrowDown' || (inField && event.key === 'Enter')) next = buttons[index + 1];
    else if (event.key === 'ArrowUp') next = inField ? buttons.at(-1) : buttons[index - 1] ?? input.current;
    else if (!inField && event.key === 'Home') next = buttons[0];
    else if (!inField && event.key === 'End') next = buttons.at(-1);
    else return;
    event.preventDefault();
    next?.focus();
  }

  return <div className="project-finder" onKeyDown={navigate}>
    <div className="project-finder-field">
      <input ref={input} type="text" role="searchbox" aria-label="查找项目名称" placeholder="输入项目名称"
        autoComplete="off" spellCheck={false} value={query} onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" className="secondary" aria-label="清空查找" onClick={() => {
        setQuery('');
        input.current?.focus();
      }}><X size={16} aria-hidden="true" /></button>}
    </div>
    <p className="project-progress-muted" role="status">
      {loading ? '正在刷新项目…' : !projects.length ? '暂无项目。'
        : !results.length ? '没有匹配的项目。' : `共 ${results.length} 个项目 · 仅在本地按名称查找`}
      {!loading && stale && ' 部分项目已变化，请返回刷新项目。'}
    </p>
    {!loading && results.length > 0 && <ul ref={list} className="project-finder-results" aria-label="匹配的项目">
      {results.map(({ project: item, suffix }) => <li key={item.id}>
        <button type="button" aria-current={item.id === activeId ? 'true' : undefined}
          onClick={() => onSelect(item.id)}>
          <strong>{item.name}</strong>
          <small>{item.source === 'manual' ? '手工项目' : '已有项目'}
            {!item.configured && ' · 待维护'}{item.version && ' · 版本 ' + item.version}
            {suffix && ' · 编号 ' + suffix}</small>
          {item.id === activeId && <Check size={16} aria-label="当前项目" />}
        </button>
      </li>)}
    </ul>}
  </div>;
}

function CaptureList({ items, nextCursor }: CapturePage) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const find = useMemo(() => captureFinder(items), [items]);
  const matches = find(query);
  function clear() {
    setQuery('');
    input.current?.focus();
  }
  return <>
    <div className="project-finder-field">
      <input ref={input} type="text" role="searchbox" aria-label="查找捕获标题或正文"
        placeholder="查找捕获标题或正文" maxLength={160} autoComplete="off" spellCheck={false}
        value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            clear();
          }
        }} />
      {query && <button type="button" className="secondary" aria-label="清空捕获查找" onClick={clear}>
        <X size={16} aria-hidden="true" />
      </button>}
    </div>
    <p className="project-progress-muted" role="status">
      {!query.trim() ? `仅查找本项目已加载的 ${items.length} 条内容。`
        : matches.length ? `匹配 ${matches.length} 条 · 已加载 ${items.length} 条`
          : `已加载的 ${items.length} 条中没有匹配项。${nextCursor ? '可加载更早的捕获。' : ''}`}
    </p>
    {!!matches.length && <ol>{matches.map(item => <li key={item.id}>
      <h4>{item.title}</h4>
      <time dateTime={item.createdAt}>{displayDate(item.createdAt)}</time>
      <details><summary>查看正文</summary><p>{item.text}</p></details>
    </li>)}</ol>}
  </>;
}

export function ProjectProgressPanel(props: ProgressProps) {
  const { url, sessionToken } = props.settings;
  if (!sessionToken) return <section className="project-progress-panel" aria-label="项目进度">
    <h2>项目进度</h2>
    <p className="project-progress-muted">登录账号后即可查看和维护项目进度。</p>
  </section>;
  return <AccountProgress key={JSON.stringify([url, sessionToken])} {...props} />;
}

function AccountProgress({ settings, editorStore, refreshId = 0, compactFirstScreen, destination, onCloseDestination }: ProgressProps) {
  const [account] = useState(() => ({ ...settings, token: '' }));
  const [projects, setProjects] = useState<Project[] | null>(null);
  const labels = useMemo(() => projectLabels(projects ?? []), [projects]);
  // undefined permits the initial default. null requires an explicit choice after removal.
  const [selection, selectProject] = useState<Pick<Project, 'id' | 'name'> | null>();
  const [briefId, setBriefId] = useState('');
  const [loadError, setLoadError] = useState('');
  const [panelScreen, setScreen] = useState<Screen | null>(null);
  const [returnTo, setReturnTo] = useState<'details' | null>(null);
  const store = useMemo(() => editorStore ?? createProjectEditors(), [editorStore]);
  const editors = useSyncExternalStore(store.subscribe, store.entries);
  const { setEditor } = store;
  const [stageId, setStageId] = useState('');
  const [confirmRevision, setConfirmRevision] = useState<number | null>(null);
  const [pendingKey] = useState(() => creationKey(account));
  const [creation, setCreation] = useState(() => readCreation(pendingKey));
  const [discardCreation, setDiscardCreation] = useState(false);
  const [name, setName] = useState(creation?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [capturePage, setCaptures] = useState<(CapturePage & { projectId: string }) | null>(null);
  const [captureError, setCaptureError] = useState('');
  const [captureBusy, setCaptureBusy] = useState(false);
  const captureRequest = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogHeading = useRef<HTMLHeadingElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const projectList = useRef<HTMLUListElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const detailsAction = useRef<string | undefined>(undefined);
  const editField = useRef<string | undefined>(undefined);

  const [receipt, setReceipt] = useState<Receipt>();
  const [attempt, setAttempt] = useState(0);
  // Finish an explicit project write before replacing its screen with a read-only receipt.
  const request = busy ? undefined : destination;
  const screen = request ? 'receipt' : panelScreen;
  const result = receipt?.request === request ? receipt : undefined;
  const project = request
    ? projects?.find(item => item.id === request.projectId)
    : selection === undefined ? projects?.[0] : projects?.find(item => item.id === selection?.id);
  const captures = capturePage && capturePage.projectId === project?.id ? capturePage : null;
  const canPreview = project && !busy && !loadError && !project.briefStale;
  const briefVisible = canPreview && project.id === briefId;
  const editor = project ? editors.get(project.id) : undefined;
  const draft = editor?.draft;
  const conflict = !!editor?.conflict;
  const draftIsStale = !!draft && !!project && draft.revision !== project.revision;
  const confirmStage = project?.stages.find(stage => stage.id === stageId);
  const dialogOpen = screen !== null;

  // Reveal an explicit selection in the desktop list without moving the workbench viewport.
  useLayoutEffect(() => {
    const list = projectList.current;
    const active = list?.querySelector('button[aria-pressed="true"]');
    if (!list || !active || !list.clientHeight) return;
    const box = list.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop += row.top - box.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  }, [project?.id, projects]);

  // Read the current selection, not the project that happened to be first when refresh started.
  useLayoutEffect(() => {
    if (request || !projects) return;
    if (selection === undefined) selectProject(project ? { id: project.id, name: project.name } : null);
    else if (selection && !project) closeUnavailableProject(selection);
  }, [request, selection, projects, project]);

  const loadedRefresh = useRef(refreshId);
  const backgroundRead = useRef<AbortController | null>(null);
  useEffect(() => {
    // A project action owns the list until its response is applied. A header
    // refresh requested in the meantime will read that committed revision.
    if (busy || pending.current) return;
    if (!request && projects && loadedRefresh.current === refreshId) return;
    const controller = new AbortController();
    backgroundRead.current = controller;
    loadedRefresh.current = refreshId;
    const options = { signal: controller.signal, fresh: true };
    if (request) {
      captureRequest.current?.abort();
      captureRequest.current = null;
      setCaptures(null);
      opener.current = null;
      setScreen(null);
      setReturnTo(null);
      setActionError('');
      setNotice('');
      setReceipt(undefined);
    }
    async function load() {
      const { projects: latest } = await api<{ projects: Project[] }>(account, endpoint, undefined, 'GET', false, options);
      if (options.signal.aborted) return;
      setProjects(latest);
      setLoadError('');
      if (!request) return;
      const { projectId, captureId, id } = request;
      if (![projectId, captureId, id].every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value))) {
        setReceipt({ request, error: '项目回执不完整，无法定位捕获记录。' });
        return;
      }
      if (!latest.some(item => item.id === projectId)) {
        setReceipt({ request, error: '项目不存在或当前账号已无权查看。' });
        return;
      }
      const { item } = await api<{ item: Capture }>(
        account, projectPath(projectId) + '/captures/' + encodeURIComponent(id), undefined, 'GET', false, options,
      );
      if (options.signal.aborted) return;
      if (!item || item.projectId !== projectId || item.id !== id || item.captureId !== captureId ||
        ![item.title, item.text, item.createdAt].every(value => typeof value === 'string' && value.trim())) {
        setReceipt({ request, error: '捕获记录与回执不一致，未展示内容。' });
        return;
      }
      selectProject(latest.find(item => item.id === projectId));
      setReceipt({ request, item });
    }
    void load().catch(error => {
      if (options.signal.aborted) return;
      invalidateBrief(error, request?.projectId);
      if (!request) setLoadError(errorMessage(error));
      else setReceipt({ request, error: [401, 403, 404].includes(error?.status)
        ? '捕获记录不存在或当前账号已无权查看。' : '暂时无法读取捕获记录，请稍后重试。' });
    });
    return () => {
      controller.abort();
      backgroundRead.current = null;
    };
  }, [account, request, attempt, refreshId, busy]);

  useEffect(() => {
    let request: AbortController | undefined;
    function syncCaptureCounts() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void api<{ projects: Project[] }>(account, endpoint, undefined, 'GET', false, { fresh: true, signal: controller.signal })
        .then(({ projects: latest }) => {
          if (controller.signal.aborted) return;
          const visible = new Map(latest.map(item => [item.id, item]));
          // Do not replace an open editor or allow copying a superseded snapshot.
          setProjects(current => current?.map(project => {
            const next = visible.get(project.id);
            return {
              ...project,
              captureCount: Math.max(project.captureCount, next?.captureCount ?? 0),
              briefStale: project.briefStale || !next || next.revision !== project.revision || next.name !== project.name,
            };
          }) ?? latest);
        })
        .catch(error => {
          if (!controller.signal.aborted) invalidateBrief(error);
        });
    }
    window.addEventListener('astral:project-capture-changed', syncCaptureCounts);
    return () => {
      window.removeEventListener('astral:project-capture-changed', syncCaptureCounts);
      request?.abort();
    };
  }, [account]);

  useEffect(() => {
    const node = dialog.current;
    if (dialogOpen && node && !node.open) node.showModal();
    if (!dialogOpen && node?.open) {
      node.close();
      const target = opener.current;
      (target?.getClientRects().length ? target : panelHeading.current)?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [dialogOpen]);

  useEffect(() => {
    if (!screen) return;
    if (screen === 'find') {
      dialog.current?.querySelector<HTMLInputElement>('.project-finder-field input')?.focus();
      return;
    }
    if (screen === 'edit' && editField.current) {
      const field = document.getElementById(editField.current);
      editField.current = undefined;
      if (field) {
        field.focus();
        return;
      }
    }
    const action = detailsAction.current;
    const target = screen === 'details' && action
      ? [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button[data-progress-action]:enabled') ?? [])]
        .find(button => button.dataset.progressAction === action)
      : undefined;
    (target ?? dialogHeading.current)?.focus({ preventScroll: true });
    if (screen === 'details') detailsAction.current = undefined;
  }, [screen, request, attempt]);

  useEffect(() => {
    if (screen === 'brief' && !briefVisible) dialogHeading.current?.focus();
  }, [screen, briefVisible]);

  useEffect(() => () => captureRequest.current?.abort(), []);

  function leaveScreen() {
    if (pending.current && screen !== 'find') return;
    captureRequest.current?.abort();
    captureRequest.current = null;
    setActionError('');
    if (request) {
      setReceipt(undefined);
      onCloseDestination();
      return;
    }
    setScreen(screen === 'brief' && !briefVisible ? null : returnTo);
    setReturnTo(null);
  }

  useBackLayer(dialogOpen, leaveScreen, 65);

  function wrapDialogFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(
      'button:enabled, input:enabled, textarea:enabled, select:enabled, summary, [tabindex="0"]',
    )].filter(node => node.getClientRects().length && node.tabIndex >= 0);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  function openScreen(event: MouseEvent<HTMLButtonElement>, next: Screen) {
    if (project && next !== 'create') selectProject(project);
    setDiscardCreation(false);
    if (screen === 'details') {
      detailsAction.current = event.currentTarget.dataset.progressAction;
      setReturnTo('details');
    } else {
      opener.current = event.currentTarget;
      detailsAction.current = undefined;
      setReturnTo(null);
    }
    setNotice('');
    setActionError('');
    setScreen(next);
  }

  function invalidateBrief(error: unknown, id?: string) {
    const status = (error as { status?: number })?.status;
    if (status !== 401 && status !== 403 && status !== 404 && status !== 409) return;
    setProjects(items => items?.map(item =>
      !id || item.id === id ? { ...item, briefStale: true } : item
    ) ?? null);
  }

  async function perform(action: () => Promise<void>, onError?: (error: unknown) => void) {
    if (pending.current) return;
    // Cancel synchronously, including late errors before React's next cleanup.
    backgroundRead.current?.abort();
    pending.current = true;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      if (screen === 'edit' || screen === 'confirm') invalidateBrief(error, project?.id);
      if (onError) onError(error);
      else setActionError(errorMessage(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function loadProjects() {
    const data = await api<{ projects: Project[] }>(account, endpoint, undefined, 'GET', false, { fresh: true });
    setProjects(data.projects);
    setLoadError('');
    return data.projects;
  }

  function retry() {
    if (project) selectProject(project);
    void perform(async () => { await loadProjects(); }, error => setLoadError(errorMessage(error)));
  }

  function closeUnavailableProject(unavailable: Pick<Project, 'id' | 'name'>) {
    selectProject(null);
    if (screen === 'create') return;
    captureRequest.current?.abort();
    captureRequest.current = null;
    setCaptures(null);
    setCaptureBusy(false);
    setCaptureError('');
    if (screen !== 'find') setScreen(null);
    setReturnTo(null);
    const retained = editors.has(unavailable.id) ? '。草稿已保留，项目重新可见后可继续编辑' : '';
    setNotice(`「${unavailable.name}」已不在当前账号的项目列表中${retained}。`);
  }

  function chooseProject(id: string) {
    const chosen = projects?.find(item => item.id === id);
    if (!chosen || request || loadError || (screen === 'find' && (chosen.briefStale || pending.current))) return;
    if (screen === 'find') leaveScreen();
    selectProject({ id: chosen.id, name: chosen.name });
    setNotice('');
    setCaptures(null);
    setCaptureError('');
  }

  function updateProject(updated: Project) {
    setProjects(items => {
      const list = items ?? [];
      return list.some(item => item.id === updated.id)
        ? list.map(item => item.id === updated.id ? updated : item) : [...list, updated];
    });
    selectProject(updated);
  }

  function finish(updated: Project, message: string) {
    updateProject(updated);
    setScreen(returnTo);
    setReturnTo(null);
    setNotice(message);
  }

  function clearCreation(input: Creation) {
    setCreation(null);
    setDiscardCreation(false);
    try {
      if (readCreation(pendingKey)?.requestId === input.requestId) sessionStorage.removeItem(pendingKey);
    } catch { /* Storage may be unavailable. */ }
  }

  function createProject(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    const input = creation ?? { requestId: crypto.randomUUID(), name: name.trim() };
    void perform(async () => {
      setCreation(input);
      setDiscardCreation(false);
      try {
        if (pendingKey) sessionStorage.setItem(pendingKey, JSON.stringify(input));
      } catch { /* Keep the pending request in this editor. */ }
      const { project: created } = await api<{ project: Project }>(account, endpoint + '/projects', input, 'POST');
      if (created?.id !== input.requestId || created.name !== input.name || created.source !== 'manual')
        throw new Error('创建回执与原项目不一致，请核对。');
      clearCreation(input);
      setName('');
      finish(created, creation ? '已核对原项目。' : '项目已创建。');
    }, error => {
      const status = (error as { status?: number }).status;
      if (status === 400 || status === 409) clearCreation(input);
      setActionError(errorMessage(error));
    });
  }

  function startEdit(event: MouseEvent<HTMLButtonElement>, field?: string) {
    if (!project) return;
    if (!editor) setEditor(project.id, { draft: makeDraft(project), conflict: false });
    editField.current = field;
    openScreen(event, 'edit');
  }

  function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (!project || !draft || conflict || draftIsStale) return;
    void perform(async () => {
      const { project: updated } = await api<{ project: Project }>(account, projectPath(project.id), draft, 'PATCH');
      // Saving identical content is a successful no-op with the same revision.
      if (updated?.id !== project.id || ![draft.revision, draft.revision + 1].includes(updated.revision))
        throw new Error('项目保存回执不匹配，草稿已保留。请刷新项目后核对。');
      setEditor(project.id, null, draft);
      finish(updated, '项目进度已保存。');
    }, error => {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) {
        setEditor(project.id, { draft, conflict: true }, draft);
        setActionError(status === 404 ? '项目暂不可见，草稿已保留。请刷新项目列表。'
          : '项目已被更新，草稿已保留。请刷新并核对服务器进度。');
      } else setActionError(errorMessage(error));
    });
  }

  function refreshConflict() {
    if (!project) return;
    void perform(async () => {
      const latest = (await loadProjects()).find(item => item.id === project.id);
      if (!latest) closeUnavailableProject(project);
      else if (draft?.revision === latest.revision) {
        setEditor(project.id, { draft, conflict: false }, draft);
        setNotice('项目已恢复可见，草稿可以继续编辑。');
      } else setNotice('已读取服务器进度，可展开核对。');
    });
  }

  function beginConfirm(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (!project) return;
    setStageId(id);
    setConfirmRevision(project.revision);
    openScreen(event, 'confirm');
  }

  function confirm() {
    if (!project || !confirmStage || confirmRevision !== project.revision) return;
    void perform(async () => {
      const { project: updated } = await api<{ project: Project }>(
        account, projectPath(project.id) + '/confirm', { revision: confirmRevision, stageId }, 'POST',
      );
      finish(updated, '人工确认已记录。');
    }, error => {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) {
        setConfirmRevision(null);
        setActionError(status === 404 ? '项目暂不可见，请刷新项目列表。' : '项目已被更新。请刷新，核对阶段后再确认。');
      } else setActionError(errorMessage(error));
    });
  }

  async function loadCaptures(id: string, before?: string) {
    if (captureRequest.current) return;
    const controller = new AbortController();
    captureRequest.current = controller;
    setCaptureBusy(true);
    setCaptureError('');
    try {
      const data = await api<CapturePage>(
        account, projectPath(id) + '/captures' + (before ? '?before=' + encodeURIComponent(before) : ''),
        undefined, 'GET', false, { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        if (!Array.isArray(data.items) || data.items.some(item => item.projectId !== id))
          throw new Error('捕获记录与当前项目不匹配，请重新读取。');
        setCaptures(current => ({
          projectId: id,
          items: before && current?.projectId === id ? [...current.items, ...data.items] : data.items,
          nextCursor: data.nextCursor,
        }));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if ([401, 403, 404].includes((error as { status?: number }).status ?? 0)) setCaptures(null);
        invalidateBrief(error, id);
        setCaptureError(errorMessage(error));
      }
    } finally {
      if (captureRequest.current === controller) {
        captureRequest.current = null;
        setCaptureBusy(false);
      }
    }
  }

  function openCaptures(event: MouseEvent<HTMLButtonElement>) {
    if (!project) return;
    setCaptures(null);
    openScreen(event, 'captures');
    void loadCaptures(project.id);
  }

  function openBrief(event: MouseEvent<HTMLButtonElement>) {
    if (!project || !canPreview) return;
    setBriefId(project.id);
    openScreen(event, 'brief');
  }

  const detailActions = {
    onEdit: startEdit, onConfirm: beginConfirm, onCaptures: openCaptures,
    onBrief: canPreview ? openBrief : undefined,
  };
  const finder = <button type="button" className="secondary project-finder-toggle"
    aria-label="快速找项目" title="快速找项目" aria-haspopup="dialog"
    onClick={event => openScreen(event, 'find')}>
    <Search size={16} aria-hidden="true" /><span>找项目</span>
  </button>;
  const screenTitle = screen === 'find' ? '快速找项目' : screen === 'receipt' ? '捕获记录' : screen === 'create' ? '新建项目' : screen === 'edit' ? '编辑项目进度'
    : screen === 'brief' ? '项目进展摘要' : screen === 'confirm' ? '人工确认阶段' : screen === 'captures' ? '捕获内容' : '项目详情';

  return <section className="project-progress-panel" aria-labelledby="project-progress-title">
    <header className="project-progress-panel-heading">
      <h2 id="project-progress-title" tabIndex={-1} ref={panelHeading}>项目进度</h2>
      {projects && <div className="project-progress-actions">
        <button type="button" className="secondary" disabled={busy} onClick={retry}>刷新项目</button>
        <button type="button" className="secondary" onClick={event => openScreen(event, 'create')}>
        <FolderPlus size={17} />新建项目
        </button>
      </div>}
    </header>
    {request && (!result || 'error' in result) ? null
      : loadError ? <div className="project-progress-message" role="alert">
      <p>{loadError}</p><button type="button" className="secondary" disabled={busy} onClick={retry}>重试读取项目</button>
    </div> : !projects ? <p className="project-progress-muted" role="status">正在读取项目…</p>
      : !projects.length ? <p className="project-progress-muted">暂无项目。新建项目后即可记录下一步、阶段和证据。</p>
        : <>
          {compactFirstScreen && project && <ProjectFirstScreen project={project} onEdit={startEdit} />}
          <div className="project-progress-layout">
            {!compactFirstScreen && project && <div className="project-progress-mobile project-progress-next">
              <strong>下一步</strong><p>{project.nextStep || '还没有填写下一步。'}</p>
            </div>}
            <div className="project-progress-mobile project-progress-mobile-controls">
              <label>选择项目<select value={project?.id ?? ''} onChange={event => chooseProject(event.target.value)}>
                {!project && <option value="" disabled>请选择项目</option>}
                {projects.map(item => <option key={item.id} value={item.id}>{labels.get(item.id)}</option>)}
              </select></label>
              {finder}
              <button type="button" className="secondary" disabled={!project} onClick={event => openScreen(event, 'details')}>项目详情 <ChevronRight size={16} /></button>
            </div>
            <div className="project-progress-desktop project-progress-list" role="group" aria-label="项目列表">
              {finder}
              <ul ref={projectList}>{projects.map(item => <li key={item.id}>
                <button type="button" aria-pressed={project?.id === item.id} onClick={() => chooseProject(item.id)}>
                  <strong>{labels.get(item.id)}</strong><small>{item.source === 'manual' ? '手工项目' : '已有项目'}{!item.configured && ' · 待维护'}</small>
                </button>
              </li>)}</ul>
            </div>
            <div className="project-progress-desktop">
              {project ? <ProjectDetails project={project} split promoted={compactFirstScreen} {...detailActions} />
                : <p className="project-progress-muted">请选择项目以查看进度。</p>}
            </div>
          </div>
        </>}
    {creation && !screen && <p className="project-progress-message" role="status">项目创建待核对，请从“新建项目”继续。</p>}
    {notice && !screen && <p className="project-progress-message" role="status">{notice}</p>}
    <dialog className="project-progress-dialog" ref={dialog} aria-labelledby="project-progress-dialog-title" aria-modal="true"
      onCancel={event => { event.preventDefault(); leaveScreen(); }} onKeyDown={wrapDialogFocus}>
      <header className="project-progress-dialog-heading">
        <button type="button" className="secondary" onClick={leaveScreen} disabled={busy && screen !== 'find'}><ArrowLeft size={16} />返回</button>
        <h3 id="project-progress-dialog-title" tabIndex={-1} ref={dialogHeading}>{screenTitle}</h3>
      </header>
      <div className="project-progress-dialog-body" key={screen}>
        {request && (!result ? <p className="project-progress-muted" role="status">正在读取捕获记录…</p>
          : 'error' in result ? <div className="project-progress-captures">
            <p className="project-progress-message" role="alert">{result.error}</p>
            <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取捕获</button>
          </div> : <article className="project-progress-captures project-progress-receipt" tabIndex={0} aria-label="捕获正文">
            <span className="project-progress-muted">{project?.name} · 只读</span>
            <h4>{result.item.title}</h4>
            <time dateTime={result.item.createdAt}>{displayDate(result.item.createdAt)}</time>
            <p>{result.item.text}</p>
          </article>)}
        {!request && actionError && <p className="project-progress-message" role="alert">{actionError}</p>}
        {!request && notice && screen && <p className="project-progress-message" role="status">{notice}</p>}
        {screen === 'find' && (loadError ? <p role="alert">目录读取失败，请返回重试。</p>
          : <ProjectFinder projects={projects ?? []} activeId={project?.id} loading={busy} onSelect={chooseProject} />)}
        {screen === 'brief' && (briefVisible && project
          ? <ProjectBrief key={project.id} project={project} />
          : <p className="project-progress-message" role="alert">项目进度或访问权限已变化，请返回并刷新项目。</p>)}
        {screen === 'details' && project && <ProjectDetails project={project} {...detailActions} />}
        {screen === 'create' && <form className="project-progress-form" onSubmit={createProject}>
          <fieldset disabled={busy}>
            <label>项目名称<input required pattern=".*\S.*" maxLength={limits.title} readOnly={!!creation}
              value={name} onChange={event => setName(event.target.value)} /></label>
            {creation && !busy && <p role="status" className="project-progress-muted">
              {discardCreation ? '放弃核对不会删除已经创建的项目。另建前请先刷新项目列表。'
                : '创建结果尚未确认。重试会沿用原编号，已创建的项目不会重复添加。'}
            </p>}
            <button type="submit" className="primary">{busy ? '正在创建…' : creation ? '重试原请求' : '创建项目'}</button>
            {creation && !busy && <button type="button" className="secondary" onClick={() => {
              if (!discardCreation) return setDiscardCreation(true);
              clearCreation(creation);
              setActionError('');
              setName('');
            }}>{discardCreation ? '确认放弃核对' : '放弃核对'}</button>}
          </fieldset>
        </form>}
        {screen === 'edit' && draft && project && <form className="project-progress-form" onSubmit={saveDraft}>
          <p className="project-progress-muted">{project.name}</p>
          {(conflict || draftIsStale) && <div className="project-progress-message">
            <strong>修订冲突 · 草稿已保留</strong>
            <div className="project-progress-actions">
              <button type="button" className="secondary" disabled={busy} onClick={refreshConflict}>刷新服务器进度</button>
              {draftIsStale && <button type="button" className="secondary" disabled={busy} onClick={() => {
                setEditor(project.id, { draft: { ...draft, revision: project.revision }, conflict: false });
                setActionError('');
                setNotice('草稿已采用最新修订号。保存会用草稿替换当前进度。');
              }}>保留草稿并采用最新修订</button>}
            </div>
            {draftIsStale && <details><summary>查看服务器当前进度（修订 {project.revision}）</summary>
              <ProjectDetails project={project} readOnly />
            </details>}
          </div>}
          <fieldset disabled={busy}>
            <DraftFields draft={draft} onChange={next => setEditor(project.id, { draft: next, conflict })} />
            <div className="project-progress-actions">
              <button type="submit" className="primary" disabled={conflict || draftIsStale}>{busy ? '正在处理…' : '保存进度'}</button>
              <button type="button" className="secondary" onClick={() => { setEditor(project.id, null); leaveScreen(); }}>放弃草稿</button>
            </div>
          </fieldset>
        </form>}
        {screen === 'confirm' && project && <div className="project-progress-form">
          {confirmStage ? <>
            <p><strong>{confirmStage.title}</strong> · {statuses[confirmStage.status]}</p>
            <Identity {...project} />
            <p className="project-progress-muted">确认将记录人工核对结果。阶段运行状态与证据匹配状态各自保留。</p>
          </> : <p className="project-progress-muted">服务器当前进度中已没有这个阶段。</p>}
          {confirmRevision !== project.revision ? <button type="button" className="secondary" disabled={busy} onClick={() => {
            void perform(async () => {
              const updated = (await loadProjects()).find(item => item.id === project.id);
              if (!updated) closeUnavailableProject(project);
              else setConfirmRevision(updated.revision);
            });
          }}>刷新阶段</button> : <button type="button" className="primary" disabled={busy || !confirmStage || confirmStage.confirmation?.matchesCurrent}
            onClick={confirm}>{busy ? '正在确认…' : confirmStage?.confirmation?.matchesCurrent ? '当前已确认' : '记录人工确认'}</button>}
        </div>}
        {screen === 'captures' && project && <div className="project-progress-captures">
          <h4>{project.name}</h4>
          {captureError && <p className="project-progress-message" role="alert">{captureError}</p>}
          {captureBusy && <p className="project-progress-muted" role="status">正在读取捕获内容…</p>}
          {captures?.items.length === 0 && <p className="project-progress-muted">暂无捕获内容。</p>}
          {captures && captures.items.length > 0 && <CaptureList key={project.id} {...captures} />}
          {(captures?.nextCursor || (!captures && captureError)) && <button type="button" className="secondary"
            disabled={captureBusy} onClick={() => void loadCaptures(project.id, captures?.nextCursor ?? undefined)}>
            {captureError ? '重试读取捕获' : '加载更早的捕获'}
          </button>}
        </div>}
      </div>
    </dialog>
  </section>;
}

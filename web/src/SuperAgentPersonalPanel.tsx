import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps, FormEvent, KeyboardEvent } from 'react';
import { ArrowRight, CalendarDays, CircleCheck, Clipboard, Download, Ellipsis, FolderOpen, Plus, Radar, RefreshCw, Repeat2, Target, X } from 'lucide-react';
import { api } from './data';
import { FocusRadarPage } from './FocusRadarPage';
import { SuperAgentAgenda, type AgendaItem } from './SuperAgentAgenda';
import { SuperAgentBriefings } from './SuperAgentBriefings';
import { SuperAgentCycles } from './SuperAgentCycles';
import type { Settings } from './types';
import './superagent-personal.css';
import {superagentDemoData} from './superagent-demo';

const tabs = [
  { id: 'activity', label: '动态', icon: Radar },
  { id: 'agenda', label: '日程', icon: CalendarDays },
  { id: 'briefings', label: '周期', icon: Repeat2 },
  { id: 'goals', label: '目标', icon: Target },
  { id: 'results', label: '成果', icon: FolderOpen },
] as const;
export type SuperAgentPersonalTab = typeof tabs[number]['id'];
export type SuperAgentFollowRequest = { tab: SuperAgentPersonalTab; reportId?: string; agendaItemId?: string; legacyReport?: boolean };
export type SuperAgentPersonalTask = {
  origin?: 'server' | 'computer' | 'remote' | 'dph';
  id: string;
  title: string;
  status: string;
  report?: string;
  attention?: string;
  conversationId?: string | null;
  runtime?: string;
  updatedAt?: string;
  createdAt?: string;
};
type GoalStep = { id: string; title: string; status: 'pending' | 'active' | 'done' };
type Goal = {
  id: string;
  title: string;
  description: string;
  steps: GoalStep[];
  status: 'active' | 'paused' | 'completed' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type NewGoal = Pick<Goal, 'id' | 'title' | 'steps'>;
type GoalPatch = Pick<Goal, 'revision'> & Partial<Pick<Goal, 'status' | 'steps'>>;
const goalLabels = { active: '进行中', paused: '已暂停', completed: '已完成', archived: '已归档' };
const demoGoal=superagentDemoData.goals[0] as Goal;
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请稍后重试。';
}
function when(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function GoalsView({ settings, demo, onUseSuggestion }: {
  settings: Settings;
  demo: boolean;
  onUseSuggestion?: (text: string) => void;
}) {
  const [goals, setGoals] = useState<Goal[]>(() => demo ? [demoGoal] : []);
  const [loading, setLoading] = useState(!demo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [stepsText, setStepsText] = useState('');
  const attemptedCreate = useRef<{ signature: string; payload: NewGoal } | null>(null);
  const goalDetails = useRef(new Map<string, HTMLDetailsElement>());
  const authenticated = demo || Boolean(settings.sessionToken);

  useEffect(() => {
    if (demo || !settings.sessionToken) return;
    const request = new AbortController();
    setLoading(true);
    void api<{ goals: Goal[] }>(settings, '/goals', undefined, 'GET', false, { signal: request.signal, fresh: true })
      .then(response => { if (!request.signal.aborted) setGoals(response.goals); })
      .catch(error => { if (!request.signal.aborted) setError(errorText(error)); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [demo, settings]);

  async function refresh() {
    if (!authenticated || demo || loading || busy) return;
    setLoading(true);
    setError('');
    try {
      setGoals((await api<{ goals: Goal[] }>(settings, '/goals', undefined, 'GET', false, { fresh: true })).goals);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  }

  function applyGoal(goal: Goal) {
    setGoals(previous => [goal, ...previous.filter(item => item.id !== goal.id)]);
  }

  async function createGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || !authenticated || !title.trim()) return;
    const cleanTitle = title.trim();
    const stepTitles = stepsText.split('\n').map(line => line.trim()).filter(Boolean);
    if (stepTitles.length > 60 || stepTitles.some(line => line.length > 300)) {
      setError('最多可添加 60 步，每一步限 300 个字符。');
      return;
    }
    const signature = JSON.stringify([cleanTitle, stepTitles]);
    if (attemptedCreate.current?.signature !== signature) {
      attemptedCreate.current = {
        signature,
        payload: {
          id: crypto.randomUUID(),
          title: cleanTitle,
          steps: stepTitles.map(title => ({ id: crypto.randomUUID(), title, status: 'pending' })),
        },
      };
    }
    const payload = attemptedCreate.current.payload;
    setError('');
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const goal: Goal = demo
        ? { ...payload, description: '', status: 'active', revision: 1, createdAt: now, updatedAt: now }
        : (await api<{ goal: Goal }>(settings, '/goals', payload)).goal;
      applyGoal(goal);
      attemptedCreate.current = null;
      setTitle('');
      setStepsText('');
      setCreating(false);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function updateGoal(current: Goal, changes: Omit<GoalPatch, 'revision'>) {
    if (busy || loading || !authenticated) return;
    setError('');
    setBusy(true);
    try {
      const goal = demo
        ? { ...current, ...changes, revision: current.revision + 1, updatedAt: new Date().toISOString() }
        : (await api<{ goal: Goal }>(settings, '/goals/' + current.id, { revision: current.revision, ...changes }, 'PATCH')).goal;
      applyGoal(goal);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const activeGoal = goals.find(goal => goal.status === 'active' && goal.steps.some(step => step.status !== 'done'));
  const nextStep = activeGoal?.steps.find(step => step.status === 'active') ?? activeGoal?.steps.find(step => step.status === 'pending');
  return <div className="sa-goals">
    <div className="sa-personal-section-heading">
      <h3>目标进度</h3>
      <div className="sa-personal-actions">
        {!demo && authenticated && <button className="sa-personal-action" type="button" aria-label="刷新目标" disabled={loading || busy} onClick={() => void refresh()}><RefreshCw size={15} /></button>}
        {authenticated && <button className="sa-personal-action" type="button" disabled={loading || busy} onClick={() => setCreating(value => !value)} aria-expanded={creating}>
          {creating ? <X size={15} /> : <Plus size={15} />}{creating ? '收起' : '新建目标'}
        </button>}
      </div>
    </div>
    {error && <p className="sa-personal-error" role="alert">{error}</p>}
    {!authenticated && <p className="sa-personal-empty">登录账号后可同步目标进度。</p>}
    {creating && <form className="sa-goal-form" onSubmit={createGoal}>
      <label>目标名称<input value={title} onChange={event => setTitle(event.target.value)} required maxLength={200} disabled={busy} /></label>
      <label>步骤（可选，每行一步）<textarea rows={3} value={stepsText} onChange={event => setStepsText(event.target.value)} maxLength={18060} disabled={busy} /></label>
      <button type="submit" className="sa-personal-action sa-personal-primary" disabled={busy || !title.trim()}>保存目标</button>
    </form>}
    {nextStep && activeGoal && <div className="sa-goal-next">
      <div><small>下一步 · {activeGoal.title}</small><strong>{nextStep.title}</strong></div>
      <span className="sa-personal-actions">
        {onUseSuggestion && <button type="button" className="sa-personal-action" onClick={() => {
          onUseSuggestion(`请帮我推进目标「${activeGoal.title}」的下一步「${nextStep.title}」。`);
        }}>写入对话</button>}
        <button type="button" className="sa-personal-action" aria-label="查看下一步所在的目标" onClick={() => {
          const goal = goalDetails.current.get(activeGoal.id);
          if (goal) {
            goal.open = true;
            goal.querySelector('summary')?.focus();
          }
        }}><ArrowRight size={16} /></button>
      </span>
    </div>}
    {loading && authenticated && <p className="sa-personal-empty" role="status">正在读取目标…</p>}
    {!loading && !error && authenticated && !goals.length && <p className="sa-personal-empty">还没有目标。可以从想推进的一件事开始。</p>}
    <div className="sa-goal-list">
      {goals.map(goal => {
        const done = goal.steps.filter(step => step.status === 'done').length;
        const total = goal.steps.length;
        const progress = total ? Math.round(done / total * 100) : goal.status === 'completed' ? 100 : 0;
        return <details key={goal.id} className="sa-personal-item" ref={node => {
          if (node) goalDetails.current.set(goal.id, node);
          else goalDetails.current.delete(goal.id);
        }}>
          <summary><span><strong>{goal.title}</strong><small>{goalLabels[goal.status]}{total ? ' · ' + done + '/' + total + ' 步' : ''}</small></span><Ellipsis aria-hidden="true" size={16} /></summary>
          <div className="sa-personal-item-body">
            {goal.description && <p>{goal.description}</p>}
            <progress aria-label={goal.title + '进度'} value={progress} max={100}>{progress}%</progress>
            {!!total && <ul className="sa-goal-steps">
              {goal.steps.map(step => <li key={step.id}><label><input type="checkbox" checked={step.status === 'done'} disabled={busy || loading || goal.status !== 'active'} onChange={event => {
                const status = event.target.checked ? 'done' : 'pending';
                void updateGoal(goal, { steps: goal.steps.map(item => item.id === step.id ? { ...item, status } : item) });
              }} /><span>{step.title}</span></label></li>)}
            </ul>}
            <div className="sa-personal-actions">
              {goal.status !== 'archived' && <button className="sa-personal-action" type="button" disabled={busy || loading} onClick={() => void updateGoal(goal, { status: goal.status === 'active' ? 'paused' : 'active' })}>
                {goal.status === 'active' ? '暂停目标' : goal.status === 'paused' ? '继续目标' : '重新打开'}
              </button>}
              {goal.status === 'active' && <button className="sa-personal-action" type="button" disabled={busy || loading || done !== total} onClick={() => void updateGoal(goal, { status: 'completed' })}><CircleCheck size={15} />完成目标</button>}
            </div>
          </div>
        </details>;
      })}
    </div>
  </div>;
}

function ResultsView({ tasks, onOpenTask }: {
  tasks: readonly SuperAgentPersonalTask[];
  onOpenTask?: (conversationId: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
}) {
  const [message, setMessage] = useState('');
  const results = tasks.filter(task => task.status === 'succeeded' && task.report?.trim());
  async function copy(report: string) {
    try {
      await navigator.clipboard.writeText(report);
      setMessage('成果已复制。');
    } catch {
      setMessage('暂时无法复制。可以下载成果文本。');
    }
  }
  function download(task: SuperAgentPersonalTask, report: string) {
    const title = task.title.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 70) || '成果';
    const href = URL.createObjectURL(new Blob([report], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = title + '.txt';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return <div className="sa-results">
    <div className="sa-personal-section-heading"><h3>已完成成果</h3></div>
    {message && <p className="sa-personal-status" role="status">{message}</p>}
    {!results.length && <p className="sa-personal-empty">助手完成任务并交付报告后，会出现在这里。</p>}
    <div className="sa-goal-list">
      {results.map(task => {
        const report = task.report!.trim();
        const source = task.conversationId;
        const metadata = [task.runtime, when(task.updatedAt || task.createdAt)].filter(Boolean).join(' · ');
        return <details className="sa-personal-item" key={task.id}>
          <summary><span><strong>{task.title}</strong>{metadata && <small>{metadata}</small>}</span><FolderOpen aria-hidden="true" size={16} /></summary>
          <div className="sa-personal-item-body">
            <p className="sa-result-report">{report}</p>
            <div className="sa-personal-actions">
              {source && onOpenTask && <button className="sa-personal-action" type="button" onClick={() => onOpenTask(source, task.origin)}>查看执行对话</button>}
              <button className="sa-personal-action" type="button" onClick={() => void copy(report)}><Clipboard size={15} />复制文本</button>
              <button className="sa-personal-action" type="button" onClick={() => download(task, report)}><Download size={15} />下载文本</button>
            </div>
          </div>
        </details>;
      })}
    </div>
  </div>;
}

export function SuperAgentPersonalPanel({
  settings,
  tasks,
  onOpenSource,
  onOpenTask,
  onUnreadChange,
  onUseSuggestion,
  onClose,
  onReturnChat,
  demo = false,
  initialTab = 'activity',
  request,
  embedded = false,
}: {
  settings: Settings;
  tasks: readonly SuperAgentPersonalTask[];
  onOpenSource?: ComponentProps<typeof FocusRadarPage>['onOpenSource'];
  onOpenTask?: (conversationId: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
  onUnreadChange?: (count: number) => void;
  onUseSuggestion?: (text: string) => void;
  onClose?: () => void;
  onReturnChat?: (taskId?: string) => void;
  demo?: boolean;
  initialTab?: SuperAgentPersonalTab;
  request?: SuperAgentFollowRequest;
  // 放进手机上从右侧滑出的栏目面板时，标题和关闭按钮由外面的面板提供。
  embedded?: boolean;
}) {
  const [active, setActive] = useState<SuperAgentPersonalTab>(request?.tab ?? initialTab);
  const [demoAgenda, setDemoAgenda] = useState<AgendaItem[]>([]);
  const [legacyOpen, setLegacyOpen] = useState(!!request?.legacyReport);
  const id = useId();
  const controls = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => { if (request) setActive(request.tab); }, [request]);
  useEffect(() => { if (request?.legacyReport) setLegacyOpen(true); }, [request]);
  function keyTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const choices: Partial<Record<string, number>> = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const next = choices[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(tabs[next].id);
    controls.current[next]?.focus();
  }
  return <aside className={'sa-personal-panel' + (embedded ? ' is-embedded' : '')} aria-label="个人助理面板">
    {!embedded && <header className="sa-personal-header">
      <div className="sa-personal-heading"><Target size={19} aria-hidden="true" /><h2>个人助理</h2></div>
      {onClose && <button className="sa-personal-action" type="button" aria-label="关闭个人助理面板" onClick={onClose}><X size={18} /></button>}
    </header>}
    <nav className="sa-personal-tabs" role="tablist" aria-label="个人助理内容">
      {tabs.map(({ id: tab, label, icon: Icon }, index) => <button key={tab} ref={node => { controls.current[index] = node; }} type="button" role="tab"
        id={id + '-' + tab} aria-controls={id + '-panel-' + tab} aria-selected={active === tab} tabIndex={active === tab ? 0 : -1}
        onClick={() => setActive(tab)} onKeyDown={event => keyTab(event, index)}><Icon size={15} aria-hidden="true" />{label}</button>)}
    </nav>
    <div className="sa-personal-content">
      <div role="tabpanel" id={id + '-panel-activity'} aria-labelledby={id + '-activity'} hidden={active !== 'activity'}>
        <FocusRadarPage compact settings={settings} onOpenSource={onOpenSource} onUnreadChange={onUnreadChange} demo={demo} />
      </div>
      <div role="tabpanel" id={id + '-panel-agenda'} aria-labelledby={id + '-agenda'} hidden={active !== 'agenda'}>
        <SuperAgentAgenda settings={settings} active={active === 'agenda'} demo={demo} onDemoItems={setDemoAgenda} focusId={request?.agendaItemId} />
      </div>
      <div role="tabpanel" id={id + '-panel-briefings'} aria-labelledby={id + '-briefings'} hidden={active !== 'briefings'}>
        <SuperAgentCycles settings={settings} active={active === 'briefings'} demo={demo} reportId={request?.legacyReport ? undefined : request?.reportId} onOpenTask={onOpenTask} onReturnChat={onReturnChat ?? onClose} />
        <details className="sa-legacy-briefing" open={legacyOpen} onToggle={event => setLegacyOpen(event.currentTarget.open)}><summary>旧版日程简报与历史</summary>
          <p>原计划与报告继续保留。新建通用周期计划前，可在这里暂停旧计划，避免重复整理。</p>
          {legacyOpen && <SuperAgentBriefings settings={settings} active={active === 'briefings'} demo={demo} demoItems={demoAgenda} reportId={request?.legacyReport ? request.reportId : undefined} />}
        </details>
      </div>
      <div role="tabpanel" id={id + '-panel-goals'} aria-labelledby={id + '-goals'} hidden={active !== 'goals'}>
        <GoalsView settings={settings} demo={demo} onUseSuggestion={onUseSuggestion} />
      </div>
      <div role="tabpanel" id={id + '-panel-results'} aria-labelledby={id + '-results'} hidden={active !== 'results'}>
        <ResultsView tasks={tasks} onOpenTask={onOpenTask} />
      </div>
    </div>
  </aside>;
}

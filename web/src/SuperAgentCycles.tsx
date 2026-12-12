import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  Clock3,
  FileText,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from './data';
import { manualFeedback, manualRequests } from './cycle-receipts';
import { loadSession, serverIdentity } from './session';
import { canConfirmCycle, cycleFields, cycleState, cycleTargetValue, hasCycleTarget, rebaseCycle } from './cycle-editor';
import type { Settings } from './types';
import { executionUsageLabel } from '../../shared/superagent-presentation.mjs';
import { cycleOccurrence } from '../../shared/cycle-timing.mjs';
import './superagent-cycles.css';
import { demoAction, usePersonalDemo, superagentDemoData } from './superagent-demo';

type Target =
  | { kind: 'server'; runtime?: 'DPH' | 'Pi'; projectId: string | null }
  | {
      kind: 'computer';
      deviceId: string;
      projectId: string;
      access: 'read' | 'edit';
      execute: boolean;
    };
type Draft = {
  id: string;
  name: string;
  template: 'agenda' | 'workspace' | 'review' | 'custom';
  prompt: string;
  cadence: 'once' | 'daily' | 'weekly';
  date: string | null;
  weekday: number;
  time: string;
  timezone: string;
  dstPolicy: 'shift-forward-first';
  target: Target;
  goalId: string | null;
  conversationId: string | null;
  enabled: boolean;
  historyCount: number;
};
export type CyclePlan = Draft & {
  revision: number;
  nextRunAt: string | null;
  pendingAt: string | null;
  backgroundLeaseId: string | null;
  authorization: { active: boolean; expiresAt: string | null; scope: string } | null;
  activeRunId: string | null;
  source?: { id: string; origin: 'server' | 'computer' } | null;
};
type Run = {
  id: string;
  planId: string;
  slot?: string;
  title: string;
  taskId: string;
  conversationId: string | null;
  origin: 'server' | 'computer' | 'dph';
  status: string;
  summary: string;
  attention: string;
  scheduledAt: string;
  usage: Record<string, number>;
  authorizationRequired?: boolean;
};
type Template = {
  id: Draft['template'];
  name: string;
  prompt: string;
  cadence: 'daily' | 'weekly';
  time: string;
};
type ReportPage = { runs: Run[]; nextReport?: string | null };
type Snapshot = ReportPage & {
  plans: CyclePlan[];
  templates: Template[];
  waitingCount?: number;
  olderWaiting?: Run[];
};
type Computer = {
  deviceId: string;
  projectId: string;
  deviceName: string;
  projectName: string;
  online: boolean;
  allowBackground?: boolean;
};
const templates: Template[] = [
  {
    id: 'agenda',
    name: '日程与待办',
    prompt:
      '读取当前账号日程、未完成待办及目标，列出今天最重要的三件事、截止风险与建议安排。只整理并报告，不发送外部消息。',
    cadence: 'daily',
    time: '08:30',
  },
  {
    id: 'workspace',
    name: '工作区变更',
    prompt:
      '只读检查固定项目的文件与变更，生成有依据的清单、风险与下一步。不修改文件、不执行命令。',
    cadence: 'daily',
    time: '18:00',
  },
  {
    id: 'review',
    name: '研究与目标复盘',
    prompt:
      '根据当前目标与有界的历史运行摘要，整理本周研究进展、证据缺口和下周优先级。没有依据的进展不要推测。',
    cadence: 'weekly',
    time: '18:00',
  },
];
const labels: Record<string, string> = {
  queued: '排队中',
  reserved: '已登记',
  dispatching: '正在投递',
  running: '执行中',
  waiting_user: '待你确认',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已停止',
  unknown: '结果待核对',
};
const when = (time: string | null, zone?: string) => {
  if (!time) return '—';
  try {
    return new Date(time).toLocaleString('zh-CN', {
      timeZone: zone,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return time;
  }
};
const empty: Snapshot = { plans: [], runs: [], templates };
function draftFor(t: Template = templates[0]): Draft {
  return {
    id: crypto.randomUUID(),
    name: t.name,
    template: t.id,
    prompt: t.prompt,
    cadence: t.cadence,
    time: t.time,
    date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }),
    weekday: 1,
    timezone: 'Asia/Shanghai',
    dstPolicy: 'shift-forward-first',
    target: { kind: 'server', runtime: 'DPH', projectId: null },
    goalId: null,
    conversationId: null,
    enabled: true,
    historyCount: 3,
  };
}
type SwitchEditor = { template: Template } | { planId: string } | 'close';
function demoNext(plan: Draft) {
  const next = cycleOccurrence(plan, Date.now(), 1);
  if (!next) throw new Error('一次性计划的时间已到，请按计划时区选择未来时间。');
  return new Date(next.at).toISOString();
}
export function SuperAgentCycles({
  settings,
  active,
  demo = false,
  reportId,
  onOpenTask,
  onViewTask,
  onReturnChat,
}: {
  settings: Settings;
  active: boolean;
  demo?: boolean;
  reportId?: string;
  onOpenTask?: (id: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
  onViewTask?: (id: string) => void;
  onReturnChat?: (taskId?: string) => void;
}) {
  const demoState = usePersonalDemo();
  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    demo ? ({ plans: demoState.plans, runs: demoState.runs, templates } as Snapshot) : empty,
  );
  const [computers, setComputers] = useState<Computer[]>(demo ? [superagentDemoData.computer] : []);
  const [dph, setDph] = useState<{
    available: boolean;
    configured: boolean;
    guide: string;
    projectId?: string;
    projectName?: string;
  } | null>(demo ? superagentDemoData.dph : null);
  const [projects, setProjects] = useState<{ id: string; name?: string }[]>([]);
  const [goals, setGoals] = useState<{ id: string; title: string }[]>(
    demo ? superagentDemoData.goals : [],
  );
  useEffect(() => {
    if (demo) setSnapshot({ plans: demoState.plans, runs: demoState.runs, templates } as Snapshot);
  }, [demo, demoState]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [replacement, setReplacement] = useState<SwitchEditor | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [readingOptions, setReadingOptions] = useState(false);
  const [readError, setReadError] = useState('');
  const [missingReport, setMissingReport] = useState<string>();
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [editing, setEditing] = useState<CyclePlan | null>(null);
  const [confirming, setConfirming] = useState<{
    plan: CyclePlan;
    action: 'delete' | 'revoke';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  const [requestedReport, setRequestedReport] = useState<string>();
  // Polling owns the latest snapshot. History keeps only one page and the IDs
  // needed to go back, so a newer run cannot shift an open older page.
  const [history, setHistory] = useState<(ReportPage & { trail: string[] }) | null>(null);
  const [pageError, setPageError] = useState<{ trail: string[]; missing: boolean } | null>(null);
  const [paging, setPaging] = useState(false);
  const pageRead = useRef<AbortController | null>(null);
  const reportHeading = useRef<HTMLHeadingElement>(null);
  const focusPage = useRef(false);
  function latestReports(focus = false) {
    pageRead.current?.abort();
    pageRead.current = null;
    focusPage.current = focus;
    setPaging(false);
    setPageError(null);
    setHistory(null);
    setShowWaiting(false);
  }
  useLayoutEffect(() => {
    latestReports();
    setConfirming(null);
    return () => { pageRead.current?.abort(); };
  }, [active, settings.url, settings.sessionToken, demo, reportId]);
  useLayoutEffect(() => {
    if (!focusPage.current) return;
    focusPage.current = false;
    reportHeading.current?.focus({ preventScroll: true });
    reportHeading.current?.scrollIntoView({ block: 'nearest' });
  }, [history, pageError]);
  async function readPage(trail: string[]) {
    if (!active || demo || pageRead.current || !settings.sessionToken) return;
    const before = trail.at(-1);
    if (!before) return latestReports(true);
    const controller = new AbortController();
    pageRead.current = controller;
    setPaging(true);
    try {
      const page = await api<ReportPage>(settings,
        '/superagent/cycles/reports?' + new URLSearchParams({ before }),
        undefined, 'GET', false, { fresh: true, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(page.runs) || (page.nextReport && trail.includes(page.nextReport)))
        throw new Error('分页结果不可用');
      focusPage.current = true;
      setPageError(null);
      setHistory({ ...page, trail });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setPageError({ trail, missing: (cause as { status?: number })?.status === 404 });
    } finally {
      if (pageRead.current === controller) {
        pageRead.current = null;
        setPaging(false);
      }
    }
  }
  function updateDraft(next: Draft) {
    if (operation.current) return;
    setDraft(next);
    setDraftDirty(true);
    setReplacement(null);
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const operation = useRef(false);
  const version = useRef(0);
  const requests = useMemo(() => {
    const session = demo ? null : loadSession(settings);
    const owner = session && session.token === settings.sessionToken ? session.user.id : '';
    return manualRequests(serverIdentity(settings), owner);
  }, [settings.url, settings.sessionToken, demo]);
  const reports = useRef(new Map<string, HTMLDetailsElement>());
  const signedIn = demo || !!settings.sessionToken;
  const targetRun = reportId === missingReport ? undefined : reportId;
  async function read() {
    const path =
      '/superagent/cycles' + (targetRun ? '?' + new URLSearchParams({ run: targetRun }) : '');
    return api<Snapshot>(settings, path, undefined, 'GET', false, { fresh: true });
  }
  function readFailed(cause: unknown) {
    if (targetRun && (cause as { status?: number })?.status === 404) {
      // A missing link must not prevent reading the ordinary list or open a different report.
      setMissingReport(targetRun);
      setRequestedReport(undefined);
      setReadError('');
      return;
    }
    setReadError(cause instanceof Error ? cause.message : '读取周期计划失败。');
  }
  useEffect(() => {
    if (!active || demo || !settings.sessionToken) return;
    let disposed = false,
      fetching = false;
    const refresh = async () => {
      if (fetching || operation.current || document.hidden) return;
      fetching = true;
      const current = version.current;
      try {
        const next = await read();
        if (!disposed && version.current === current) {
          setSnapshot(next);
          setReadError('');
        }
      } catch (e) {
        if (!disposed && version.current === current) readFailed(e);
      } finally {
        fetching = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [active, demo, settings, targetRun, reload]);

  useEffect(() => {
    if (!active || demo || !settings.sessionToken) return;
    const controller = new AbortController();
    const options = { fresh: true, signal: controller.signal };
    setReadingOptions(true);
    void Promise.allSettled([
      api<{
        computers?: Computer[];
        runtimeAvailability?: {
          DPH?: {
            available: boolean;
            configured: boolean;
            guide: string;
            projectId?: string;
            projectName?: string;
          };
        };
      }>(settings, '/superagent/tasks', undefined, 'GET', false, options),
      api<{ projects: { id: string; name?: string }[] }>(
        settings,
        '/pi/projects',
        undefined,
        'GET',
        false,
        options,
      ),
      api<{ goals: { id: string; title: string }[] }>(settings, '/goals', undefined, 'GET', false, options),
    ]).then(([c, p, g]) => {
      if (controller.signal.aborted) return;
      setComputers(c.status === 'fulfilled' ? c.value.computers ?? [] : []);
      setDph(c.status === 'fulfilled' ? c.value.runtimeAvailability?.DPH ?? null : null);
      setProjects(p.status === 'fulfilled' ? p.value.projects ?? [] : []);
      setGoals(g.status === 'fulfilled' ? g.value.goals ?? [] : []);
      setReadingOptions(false);
    });
    return () => controller.abort();
  }, [active, demo, settings, catalogVersion]);
  useEffect(() => {
    setMissingReport(undefined);
    setReadError('');
    setRequestedReport(active ? reportId : undefined);
  }, [active, reportId]);
  useEffect(() => {
    if (!active || !requestedReport) return;
    if ((showWaiting || history || pageRead.current || pageError) && !reports.current.has(requestedReport)) {
      latestReports();
      return;
    }
    if (!showAllRuns) {
      setShowAllRuns(true);
      return;
    }
    const report = reports.current.get(requestedReport);
    if (report) {
      report.open = true;
      report.querySelector('summary')?.focus({ preventScroll: true });
      report.scrollIntoView({ block: 'nearest' });
      // Subsequent polling must not reopen a collapsed report or steal focus.
      setRequestedReport(undefined);
    }
  }, [active, requestedReport, snapshot.runs, showAllRuns, history, pageError, paging, showWaiting]);
  async function perform(action?: () => Promise<void>, saving = false) {
    if (operation.current) return;
    operation.current = true;
    version.current++;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action?.();
      if (!demo) {
        try {
          setSnapshot(await read());
          setReadError('');
        } catch (cause) {
          readFailed(cause);
        }
      }
    } catch (e) {
      if (saving && editing && [404, 409].includes((e as { status?: number })?.status ?? 0))
        setConflict(true);
      else {
        setError(e instanceof Error ? e.message : '操作失败，请刷新核对。');
        if (!saving && (e as { status?: number })?.status === 409) setReload(n => n + 1);
      }
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  function replaceEditor(next: SwitchEditor, confirmed = false) {
    if (operation.current) return;
    if (next !== 'close' && 'planId' in next && editing?.id === next.planId && draft) return;
    if (!confirmed && draft && draftDirty) {
      setReplacement(next);
      return;
    }
    setReplacement(null);
    const plan = next !== 'close' && 'planId' in next ? snapshot.plans.find(item => item.id === next.planId) : undefined;
    if (next !== 'close' && 'planId' in next && !plan) {
      setError('计划已不可用，已保留当前草稿。');
      return;
    }
    setConfirming(null);
    setConflict(false);
    setEditing(plan ?? null);
    setDraftDirty(false);
    setError('');
    if (next === 'close' || 'planId' in next) {
      setDraft(plan ? cycleFields(plan) : null);
      return;
    }
    const t = next.template;
    const data = draftFor(t);
    if (dph?.configured && dph.projectId)
      data.target = { kind: 'server', runtime: 'DPH', projectId: dph.projectId };
    if (t.id === 'workspace' && !dph?.configured) {
      if (computers[0])
        data.target = {
          kind: 'computer',
          deviceId: computers[0].deviceId,
          projectId: computers[0].projectId,
          access: 'read',
          execute: false,
        };
      else if (projects[0])
        data.target = { kind: 'server', runtime: 'Pi', projectId: projects[0].id };
    }
    setDraft(data);
  }
  const latest = editing && snapshot.plans.find(item => item.id === editing.id);
  const stale = !!editing && (conflict || !latest || latest.revision !== editing.revision);
  const missingTarget = !!draft && !hasCycleTarget(draft.target, dph, projects, computers);
  const missingGoal = !!draft?.goalId && !goals.some(goal => goal.id === draft.goalId);
  const saveBlocked = busy || !signedIn || stale || missingTarget || missingGoal || readingOptions;
  function reconcile(keep: boolean) {
    if (operation.current || !editing || !draft || !latest || latest.revision <= editing.revision) return;
    setDraft(keep ? rebaseCycle(editing, draft, latest) : cycleFields(latest));
    setEditing(latest);
    setDraftDirty(keep);
    setConflict(false);
    setError('');
    setReplacement(null);
    setNotice(keep ? '已保留本机修改，请核对后再保存。' : '已采用服务器版本。');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saveBlocked) return;
    await perform(async () => {
      const { id, ...fields } = draft;
      let saved: CyclePlan;
      if (demo) {
        const plan: CyclePlan = {
          ...draft,
          revision: (editing?.revision ?? 0) + 1,
          nextRunAt: draft.enabled ? demoNext(draft) : null,
          authorization: editing?.authorization ?? null,
          backgroundLeaseId: null,
          pendingAt: null,
          activeRunId: null,
        };
        demoAction({ type: 'save', plan });
        saved = plan;
      } else
        saved = (await api<{ plan: CyclePlan }>(
          settings,
          '/superagent/cycles' + (editing ? '/' + id : ''),
          editing ? { ...fields, revision: editing.revision } : draft,
          editing ? 'PATCH' : 'POST',
        )).plan;
      if (saved?.id !== id) throw new Error('计划保存结果待核对，请刷新确认。');
      setDraft(null);
      setDraftDirty(false);
      setReplacement(null);
      setConflict(false);
      setEditing(null);
      setNotice('计划已保存，' + (saved.enabled && saved.nextRunAt
        ? '下次运行 ' + when(saved.nextRunAt, saved.timezone) : cycleState(saved)) + '。');
    }, true);
  }
  async function change(plan: CyclePlan, action: 'pause' | 'delete' | 'run' | 'revoke') {
    await perform(async () => {
      if (action === 'run' && !demo) {
        const id = requests.begin(plan.id);
        const { run } = await api<{ run: Run | { merged: true } }>(
          settings, '/superagent/cycles/' + plan.id + '/run', { id },
        );
        const feedback = manualFeedback(run, plan.id, id);
        if (feedback.resolved) requests.finish(plan.id, id);
        setNotice(feedback.message);
        return;
      }
      if (demo) {
        const nextRunAt = action === 'pause' && !plan.enabled ? demoNext(plan) : null;
        const state = demoAction({ type: action, planId: plan.id, nextRunAt });
        if (action === 'run') {
          const recent = state.runs.find((item: Run) => item.planId === plan.id);
          setNotice('演示运行' + (labels[recent?.status] ?? '结果待核对') + '。');
          return;
        }
      } else if (action === 'pause')
        await api(
          settings,
          '/superagent/cycles/' + plan.id,
          { revision: plan.revision, enabled: !plan.enabled },
          'PATCH',
        );
      else
        await api(
          settings,
          '/superagent/cycles/' + plan.id + (action === 'revoke' ? '/revoke' : ''),
          { revision: plan.revision },
          action === 'delete' ? 'DELETE' : 'POST',
        );
      const pending = requests.read(plan.id);
      if (action === 'delete' && pending) requests.finish(plan.id, pending);
      setNotice(
        action === 'delete'
          ? '计划已删除，历史报告保留。'
          : action === 'revoke'
            ? '后台授权已撤销。'
            : plan.enabled
              ? '计划已暂停，已请求停止本期任务。'
              : '计划已恢复。',
      );
    });
  }
  const targetValue = draft ? cycleTargetValue(draft.target) : '';
  const targetLabel = (target: Target) =>
    target.kind === 'server'
      ? (target.runtime === 'DPH' ? 'DPH（默认）' : 'Pi（兼容）') +
        (target.projectId
          ? ' / ' +
            (target.runtime === 'DPH'
              ? (dph?.projectId === target.projectId ? dph.projectName || target.projectId : target.projectId)
              : (projects.find((p) => p.id === target.projectId)?.name ?? target.projectId))
          : '')
      : computers.find((c) => c.deviceId === target.deviceId && c.projectId === target.projectId)
        ? (() => {
            const c = computers.find(
              (c) => c.deviceId === target.deviceId && c.projectId === target.projectId,
            )!;
            return c.deviceName + ' / ' + c.projectName;
          })()
        : '电脑 ' + target.deviceId + ' / ' + target.projectId;
  const page = history ?? snapshot;
  const waiting = [...snapshot.runs.filter(run => run.status === 'waiting_user'), ...(snapshot.olderWaiting ?? [])];
  const waitingCount = snapshot.waitingCount ?? waiting.length;
  const displayedRuns = showWaiting ? waiting : showAllRuns
    ? page.runs
    : [...snapshot.runs]
        .sort((a, b) => Number(b.status === 'waiting_user') - Number(a.status === 'waiting_user'))
        .slice(0, 2);
  return (
    <section className="sa-cycles" aria-label="周期计划管理">
      <header className="sa-personal-section-heading">
        <div>
          <h3>周期跟进</h3>
          <p>
            {snapshot.plans.length || waitingCount
              ? `${snapshot.plans.length} 个计划 · ${waitingCount} 项待确认`
              : '按时整理，结果回到管家。'}
          </p>
          {!!waiting.length && !showWaiting && <button type="button" className="sa-personal-action"
            onClick={() => {
              latestReports();
              setShowAllRuns(true);
              setShowWaiting(true);
              setRequestedReport(waiting[0].id);
            }}>查看待确认运行</button>}
        </div>
        <button
          type="button"
          className="sa-personal-action"
          disabled={!signedIn || busy}
          onClick={() => replaceEditor({ template: templates[0] })}
        >
          <Plus size={14} />
          新建计划
        </button>
      </header>
      {!signedIn && <p className="sa-personal-empty">请登录后管理周期计划。</p>}
      {reportId && missingReport === reportId && (
        <p className="sa-personal-empty" role="status">通知指向的周期报告已不可用。你仍可查看其他计划和最近运行。</p>
      )}
      {readError && (
        <div className="sa-personal-error" role="alert">
          {readError}{' '}
          <button type="button" className="sa-personal-action" disabled={busy}
            onClick={() => { setReadError(''); setReload(n => n + 1); }}>重新读取</button>
        </div>
      )}
      {error && (
        <p className="sa-personal-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <div className="sa-cycles-notice" role="status">
          <span>{notice}</span>
          <button type="button" aria-label="关闭操作反馈" onClick={() => setNotice('')}>
            <X size={13} />
          </button>
        </div>
      )}
      <div
        className={'sa-cycle-templates' + (snapshot.plans.length ? ' is-compact' : '')}
        aria-label="快捷新建"
      >
        {templates.map((t) => (
          <button
            type="button"
            key={t.id}
            aria-label={t.name}
            title={t.name}
            disabled={!signedIn || busy}
            onClick={() => replaceEditor({ template: t })}
          >
            <FileText size={14} />
            <span>
              {snapshot.plans.length
                ? { agenda: '日程', workspace: '工作区', review: '周复盘', custom: '自定义' }[t.id]
                : t.name}
            </span>
            <Plus size={13} />
          </button>
        ))}
      </div>
      {draft && (
        <form className="sa-cycle-form" onSubmit={(event) => void save(event)}>
          <div className="sa-personal-section-heading">
            <strong>{editing ? '编辑计划' : '新建计划'}</strong>
            <button
              type="button"
              className="sa-personal-action"
              aria-label="关闭计划编辑"
              disabled={busy}
              onClick={() => replaceEditor('close')}
            >
              <X size={16} />
            </button>
          </div>
          <fieldset disabled={busy}>
          {replacement && (
            <div className="sa-cycle-confirm" role="alert">
              <span>放弃未保存修改？</span>
              <div>
                <button
                  type="button"
                  className="sa-personal-action"
                  onClick={() => setReplacement(null)}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  className="sa-cycle-confirm-danger"
                  onClick={() => replaceEditor(replacement, true)}
                >
                  放弃
                </button>
              </div>
            </div>
          )}
          {stale && editing && <div className="sa-cycle-review" role="group" aria-label="核对周期计划">
            <strong role="alert">计划已更新或不可用，已保留本机草稿。</strong>
            <button type="button" className="sa-personal-action" onClick={() => void perform()}>重新读取计划</button>
            {latest && latest.revision > editing.revision && <>
              <strong>服务器版本 {latest.revision} · {latest.name}</strong>
              <p>{latest.prompt}</p>
              <span>{latest.cadence === 'weekly' ? '每周' + latest.weekday : latest.cadence === 'once' ? latest.date : '每天'} {latest.time} · {latest.timezone}</span>
              <span>{targetLabel(latest.target)} · {cycleState(latest)}</span>
              <small>保留本机修改会沿用你改过的字段，其他字段采用服务器版本。核对后再保存。</small>
              <div>
                <button type="button" className="sa-personal-action" onClick={() => reconcile(true)}>保留我的修改</button>
                <button type="button" className="sa-personal-action" onClick={() => reconcile(false)}>采用服务器版本</button>
              </div>
            </>}
          </div>}
          <label>
            名称
            <input
              required
              maxLength={120}
              value={draft.name}
              onChange={(e) => updateDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            本期要完成什么
            <textarea
              required
              maxLength={4000}
              rows={4}
              value={draft.prompt}
              onChange={(e) => updateDraft({ ...draft, prompt: e.target.value })}
            />
          </label>
          <div className="sa-cycle-fields">
            <label>
              频率
              <select
                value={draft.cadence}
                onChange={(e) =>
                  updateDraft({ ...draft, cadence: e.target.value as Draft['cadence'] })
                }
              >
                <option value="once">一次性</option>
                <option value="daily">每日</option>
                <option value="weekly">每周</option>
              </select>
            </label>
            <label>
              时间
              <input
                required
                type="time"
                value={draft.time}
                onChange={(e) => updateDraft({ ...draft, time: e.target.value })}
              />
            </label>
          </div>
          {draft.cadence === 'once' && (
            <label>
              日期
              <input
                type="date"
                required
                value={draft.date ?? ''}
                onChange={(e) => updateDraft({ ...draft, date: e.target.value })}
              />
            </label>
          )}
          {draft.cadence === 'weekly' && (
            <label>
              星期
              <select
                value={draft.weekday}
                onChange={(e) => updateDraft({ ...draft, weekday: Number(e.target.value) })}
              >
                {['一', '二', '三', '四', '五', '六', '日'].map((label, i) => (
                  <option key={label} value={i + 1}>
                    星期{label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            时区
            <input
              required
              list="sa-cycle-zones"
              value={draft.timezone}
              onChange={(e) => updateDraft({ ...draft, timezone: e.target.value })}
            />
            <datalist id="sa-cycle-zones">
              <option>Asia/Shanghai</option>
              <option>America/New_York</option>
              <option>Europe/London</option>
              <option>Asia/Tokyo</option>
              <option>UTC</option>
            </datalist>
          </label>
          <small>夏令时跳过的时刻向后顺延；重复时刻仅运行第一次。</small>
          <label>
            固定执行目标
            <select
              value={targetValue}
              onChange={(e) => {
                const value = e.target.value;
                if (value.startsWith('dph:'))
                  updateDraft({
                    ...draft,
                    target: { kind: 'server', runtime: 'DPH', projectId: value.slice(4) || null },
                  });
                else if (value.startsWith('server:'))
                  updateDraft({
                    ...draft,
                    target: { kind: 'server', runtime: 'Pi', projectId: value.slice(7) || null },
                  });
                else {
                  const c = computers.find((c) => c.deviceId + ':' + c.projectId === value);
                  if (!c) return;
                  updateDraft({
                    ...draft,
                    target: {
                      kind: 'computer',
                      deviceId: c.deviceId,
                      projectId: c.projectId,
                      access: 'read',
                      execute: false,
                    },
                  });
                }
              }}
            >
              {missingTarget && <option value={targetValue} disabled>
                {targetLabel(draft.target)} · {readingOptions ? '核对中' : '暂不可用'}
              </option>}
              {targetValue === 'dph:' && dph?.projectId && <option value="dph:">DPH · 未固定项目</option>}
              <option value={'dph:' + (dph?.projectId ?? '')}>
                DPH（默认）{dph?.projectName ? ' / ' + dph.projectName : ' · 未关联'}
              </option>
              <option value="server:">Pi（兼容）· 日程与资料</option>
              {projects.map((p) => (
                <option key={p.id} value={'server:' + p.id}>
                  Pi（兼容） / {p.name ?? p.id}
                </option>
              ))}
              {computers.map((c) => (
                <option key={c.deviceId + c.projectId} value={c.deviceId + ':' + c.projectId}>
                  我的电脑 / {c.deviceName} / {c.projectName}
                  {c.online ? '' : '（离线）'}
                </option>
              ))}
            </select>
          </label>
          {draft.target.kind === 'server' &&
            draft.target.runtime === 'DPH' &&
            !demo &&
            !dph?.available && (
              <p className="sa-personal-error">
                {dph?.guide || 'DPH尚未关联，请管理员配置专用DPH工作区。Pi仅在显式选择后使用。'}
              </p>
            )}
          {draft.target.kind === 'computer' && (
            <label>
              本期权限
              <select
                value={draft.target.execute ? 'execute' : draft.target.access}
                onChange={(e) => {
                  if (draft.target.kind === 'computer')
                    updateDraft({
                      ...draft,
                      target: {
                        ...draft.target,
                        access: e.target.value === 'read' ? 'read' : 'edit',
                        execute: e.target.value === 'execute',
                      },
                    });
                }}
              >
                <option value="read">只读检查</option>
                <option value="edit">修改文件 · 需要后台授权</option>
                <option value="execute">文件与命令 · 需要后台授权</option>
              </select>
            </label>
          )}
          <label>
            关联目标
            <select
              value={draft.goalId ?? ''}
              onChange={(e) => updateDraft({ ...draft, goalId: e.target.value || null })}
            >
              <option value="">不关联目标</option>
              {missingGoal && <option value={draft.goalId!} disabled>原目标 {draft.goalId} · 暂不可用</option>}
              {goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </label>
          {(missingTarget || missingGoal) && <div className="sa-cycle-review" role="status">
            <span>{readingOptions ? '正在核对原选项…' : '原选项暂不可用。请重新读取或明确选择其他目标，草稿会保留。'}</span>
            {!demo && <button type="button" className="sa-personal-action" disabled={readingOptions}
              onClick={() => setCatalogVersion(value => value + 1)}>重新读取选项</button>}
          </div>}
          <label>
            关联原对话 ID（选填）
            <input
              value={draft.conversationId ?? ''}
              onChange={(e) => updateDraft({ ...draft, conversationId: e.target.value || null })}
              placeholder="留空，每次运行自动建立记录"
            />
          </label>
          <small>
            电脑需要在线并在本机开启后台任务权限。写入与命令每期重查独立租约；缺失授权时回到管家等待你确认。
          </small>
          <button className="primary" type="submit" disabled={saveBlocked}>
            {busy ? '保存中…' : '保存计划'}
          </button>
          </fieldset>
        </form>
      )}
      <div className="sa-cycle-reports">
        <div className="sa-cycle-reports-heading">
          <h3 ref={reportHeading} tabIndex={-1}>{showWaiting ? '待确认运行' : history ? '历史运行' : '最近运行'}</h3>
          {(showWaiting || history || snapshot.runs.length > 2) && (
            <button
              type="button"
              className="sa-personal-action"
              onClick={() => { latestReports(); setShowAllRuns(!showAllRuns); }}
            >
              {showWaiting ? '返回最近运行' : showAllRuns ? '收起记录' : '查看全部运行'}
            </button>
          )}
        </div>
        {!showWaiting && showAllRuns && (history || page.nextReport || pageError) && (
          <div className="sa-cycle-pager" role="group" aria-label="运行记录翻页" aria-busy={paging}>
            {history && <small>第 {history.trail.length + 1} 页 · 按打开时的状态显示</small>}
            {(history || pageError) && <button type="button" className="sa-personal-action"
              onClick={() => latestReports(true)}>回到最新</button>}
            {history && history.trail.length > 1 && !pageError && <button type="button"
              className="sa-personal-action" disabled={paging}
              onClick={() => void readPage(history.trail.slice(0, -1))}>较新一页</button>}
            {pageError ? <>
              {!pageError.missing && <button type="button" className="sa-personal-action" disabled={paging}
                onClick={() => void readPage(pageError.trail)}>重试翻页</button>}
              <small role="status">{pageError.missing ? '历史记录已变化，请回到最新。' : '翻页失败，当前记录已保留。'}</small>
            </> : page.nextReport && <button type="button" className="sa-personal-action" disabled={paging}
              onClick={() => void readPage([...(history?.trail ?? []), page.nextReport!])}>更早运行</button>}
            {paging && <small role="status">正在读取运行记录…</small>}
          </div>
        )}
        {displayedRuns.map((run) => (
          <details
            key={run.id}
            ref={(node) => {
              if (node) reports.current.set(run.id, node);
              else reports.current.delete(run.id);
            }}
            className="sa-cycle-report"
          >
            <summary>
              <span>{run.title}</span>
              <small>
                {when(run.scheduledAt)} · {labels[run.status] ?? run.status}
              </small>
            </summary>
            <p>{run.summary || run.attention || '结果将自动同步到这里和管家对话。'}</p>
            {run.status === 'waiting_user' && run.taskId && onViewTask && (
              <button type="button" className="sa-personal-action" onClick={() => onViewTask(run.taskId)}>
                查看待确认任务
              </button>
            )}
            {run.status === 'waiting_user' && !onViewTask && onReturnChat && (
              <button
                type="button"
                className="sa-personal-action"
                onClick={() => onReturnChat(run.taskId)}
              >
                返回管家处理授权
              </button>
            )}
            {!run.authorizationRequired && run.conversationId && onOpenTask && (
              <button
                type="button"
                className="sa-personal-action"
                onClick={() => onOpenTask(run.conversationId!, run.origin)}
              >
                执行对话
                <ArrowUpRight size={13} />
              </button>
            )}
            {Object.keys(run.usage).length > 0 && (
              <small>本次用量 {executionUsageLabel(run.usage)}</small>
            )}
          </details>
        ))}
        {!displayedRuns.length && <p className="sa-personal-empty">{showWaiting ? '当前没有待确认的运行。' : history ? '没有更早的运行。' : '暂无运行报告。'}</p>}
        {!showWaiting && showAllRuns && displayedRuns.length > 8 && (history || page.nextReport) && (
          <button type="button" className="sa-personal-action" onClick={() => {
            reportHeading.current?.focus({ preventScroll: true });
            reportHeading.current?.scrollIntoView({ block: 'start' });
          }}>返回翻页栏</button>
        )}
      </div>
      <div className="sa-cycle-list">
        <h3 className="sa-cycle-section-title">我的计划</h3>
        {snapshot.plans.map((plan) => {
          const confirmed = confirming?.plan.id === plan.id ? confirming : null;
          const stale = confirmed && !canConfirmCycle(confirmed.plan, plan, confirmed.action);
          const pending = !demo && requests.read(plan.id);
          const matchesPending = (run: Run) => run.planId === plan.id && run.slot === 'manual:' + pending;
          const report = pending && (snapshot.runs.find(matchesPending) ?? history?.runs.find(matchesPending));
          return <article className="sa-cycle" key={plan.id}>
            <div className="sa-cycle-heading">
              <CalendarClock size={16} />
              <strong>{plan.name}</strong>
              <span className={'sa-cycle-state' + (plan.enabled && plan.nextRunAt ? ' enabled' : '')}>
                {cycleState(plan)}
              </span>
            </div>
            <p>
              {plan.cadence === 'once'
                ? plan.date
                : plan.cadence === 'weekly'
                  ? '每周' + ['一', '二', '三', '四', '五', '六', '日'][plan.weekday - 1]
                  : '每天'}{' '}
              {plan.time} · {plan.timezone === 'Asia/Shanghai' ? '北京时间' : plan.timezone}
            </p>
            <p>{targetLabel(plan.target)}</p>
            {pending && (
              <p role="status" className="sa-cycle-next">
                {report
                  ? '上次手动运行' + (labels[report.status] ?? '结果待核对') + '，请先核对报告。'
                  : '上次运行回执待核对。重试会沿用原编号。'}
              </p>
            )}
            <p className="sa-cycle-next">
              <Clock3 size={13} />
              {plan.enabled
                ? plan.nextRunAt ? '下次 ' + when(plan.nextRunAt, plan.timezone) : '没有后续自动运行'
                : '暂停期间不会自动运行'}
              {plan.activeRunId && ' · 本期进行中'}
            </p>
            {plan.pendingAt && (
              <p>已有任务执行中，合并保留最近一期 {when(plan.pendingAt, plan.timezone)}</p>
            )}
            {plan.target.kind === 'computer' && (
              <p className="sa-cycle-permission">
                <ShieldCheck size={13} />
                {plan.authorization?.active
                  ? plan.authorization.expiresAt
                    ? '后台授权至 ' + when(plan.authorization.expiresAt, plan.timezone)
                    : plan.authorization.scope === 'once'
                      ? '仅本期授权'
                      : '后台授权有效，直到撤销'
                  : plan.target.access === 'read'
                    ? '只读 · 仍需本机允许后台任务'
                    : '本期触发后将向你申请独立后台授权'}
              </p>
            )}
            {confirmed ? (
              <div className="sa-cycle-confirm" role="alert">
                <span>
                  {stale ? '计划或授权已更新，原确认已失效。请取消后核对最新内容。' : confirmed.action === 'delete'
                    ? '确认删除计划？（历史报告保留）'
                    : '确认撤销后台授权？（在途任务将停止）'}
                </span>
                <div>
                  <button
                    type="button"
                    className="sa-personal-action"
                    disabled={busy}
                    onClick={() => setConfirming(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="sa-cycle-confirm-danger"
                    disabled={busy || !!stale}
                    onClick={() => {
                      if (stale) return;
                      setConfirming(null);
                      void change(confirmed.plan, confirmed.action);
                    }}
                  >
                    {confirmed.action === 'delete' ? '确认删除' : '确认撤销'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="sa-cycle-actions">
                {plan.source && onOpenTask && (
                  <button
                    type="button"
                    onClick={() => onOpenTask(plan.source!.id, plan.source!.origin)}
                  >
                    关联对话
                    <ArrowUpRight size={13} />
                  </button>
                )}
                {pending && report ? (
                  <>
                    <button type="button" onClick={() => setRequestedReport(report.id)}>
                      <FileText size={13} />
                      查看本次报告
                    </button>
                    <button type="button" disabled={busy} onClick={() => void perform(async () => {
                      requests.finish(plan.id, pending);
                      setNotice('已核对原报告，未发起新的运行。');
                    })}>
                      已核对本次结果
                    </button>
                  </>
                ) : (
                  <button type="button" disabled={busy} onClick={() => void change(plan, 'run')}>
                    <Play size={13} />
                    {pending ? '按原编号重试' : '立即运行'}
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => void change(plan, 'pause')}>
                  {plan.enabled ? <Pause size={13} /> : <Play size={13} />}
                  {plan.enabled ? '暂停' : '恢复'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => replaceEditor({ planId: plan.id })}
                >
                  <Pencil size={13} />
                  编辑
                </button>
                <button
                  type="button"
                  className="sa-cycle-danger-trigger"
                  disabled={busy}
                  onClick={() => setConfirming({ plan, action: 'delete' })}
                >
                  <Trash2 size={13} />
                  删除
                </button>
                {plan.authorization?.active && (
                  <button
                    type="button"
                    className="sa-cycle-danger-trigger"
                    disabled={busy}
                    onClick={() => setConfirming({ plan, action: 'revoke' })}
                  >
                    撤销后台授权
                  </button>
                )}
              </div>
            )}
          </article>;
        })}
      </div>
      {!snapshot.plans.length && signedIn && !draft && (
        <p className="sa-personal-empty">还没有周期计划。从模板开始，或告诉管家你的跟进安排。</p>
      )}
    </section>
  );
}

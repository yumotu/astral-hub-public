import { useEffect, useRef, useState } from 'react';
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
type Snapshot = { plans: CyclePlan[]; runs: Run[]; templates: Template[] };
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
function planFields(plan: CyclePlan): Draft {
  return Object.fromEntries(
    Object.keys(draftFor()).map((key) => [key, plan[key as keyof Draft]]),
  ) as Draft;
}
export function SuperAgentCycles({
  settings,
  active,
  demo = false,
  reportId,
  onOpenTask,
  onReturnChat,
}: {
  settings: Settings;
  active: boolean;
  demo?: boolean;
  reportId?: string;
  onOpenTask?: (id: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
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
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const [editing, setEditing] = useState<CyclePlan | null>(null);
  const [confirming, setConfirming] = useState<{
    planId: string;
    action: 'delete' | 'revoke';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showAllRuns, setShowAllRuns] = useState(false);
  function updateDraft(next: Draft) {
    setDraft(next);
    setDraftDirty(true);
    setDiscardConfirm(false);
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const operation = useRef(false);
  const version = useRef(0);
  const nonces = useRef(new Map<string, string>());
  const reports = useRef(new Map<string, HTMLDetailsElement>());
  const signedIn = demo || !!settings.sessionToken;
  async function read() {
    const path =
      '/superagent/cycles' + (reportId ? '?' + new URLSearchParams({ run: reportId }) : '');
    return api<Snapshot>(settings, path, undefined, 'GET', false, { fresh: true });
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
          setError('');
        }
      } catch (e) {
        if (!disposed) setError(e instanceof Error ? e.message : '读取周期计划失败。');
      } finally {
        fetching = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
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
      }>(settings, '/superagent/tasks', undefined, 'GET'),
      api<{ projects: { id: string; name?: string }[] }>(
        settings,
        '/pi/projects',
        undefined,
        'GET',
      ),
      api<{ goals: { id: string; title: string }[] }>(settings, '/goals', undefined, 'GET'),
    ]).then(([c, p, g]) => {
      if (disposed) return;
      if (c.status === 'fulfilled') {
        setComputers(c.value.computers ?? []);
        setDph(c.value.runtimeAvailability?.DPH ?? null);
      }
      if (p.status === 'fulfilled') setProjects(p.value.projects);
      if (g.status === 'fulfilled') setGoals(g.value.goals);
    });
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [active, demo, settings, reportId]);
  useEffect(() => {
    if (!active || !reportId) return;
    if (!showAllRuns) {
      setShowAllRuns(true);
      return;
    }
    const report = reports.current.get(reportId);
    if (report) {
      report.open = true;
      report.scrollIntoView({ block: 'nearest' });
    }
  }, [active, reportId, snapshot.runs, showAllRuns]);
  async function perform(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    version.current++;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (!demo) setSnapshot(await read());
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请刷新核对。');
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  function newPlan(t: Template) {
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
    setEditing(null);
    setDraft(data);
    setDraftDirty(false);
    setDiscardConfirm(false);
    setError('');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    await perform(async () => {
      const { id, ...fields } = draft;
      if (demo) {
        const plan: CyclePlan = {
          ...draft,
          revision: (editing?.revision ?? 0) + 1,
          nextRunAt: draft.enabled
            ? new Date(cycleOccurrence(draft, Date.now(), 1)?.at ?? Date.now()).toISOString()
            : null,
          authorization: editing?.authorization ?? null,
          backgroundLeaseId: null,
          pendingAt: null,
          activeRunId: null,
        };
        demoAction({ type: 'save', plan });
      } else
        await api(
          settings,
          '/superagent/cycles' + (editing ? '/' + id : ''),
          editing ? { ...fields, revision: editing.revision } : draft,
          editing ? 'PATCH' : 'POST',
        );
      setDraft(null);
      setDraftDirty(false);
      setDiscardConfirm(false);
      setEditing(null);
      setNotice('计划已保存，结果会按时回到管家。');
    });
  }
  async function change(plan: CyclePlan, action: 'pause' | 'delete' | 'run' | 'revoke') {
    await perform(async () => {
      if (demo) {
        demoAction({ type: action, planId: plan.id });
      } else if (action === 'run') {
        const id = nonces.current.get(plan.id) ?? crypto.randomUUID();
        nonces.current.set(plan.id, id);
        await api(settings, '/superagent/cycles/' + plan.id + '/run', { id });
        nonces.current.delete(plan.id);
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
      setNotice(
        action === 'run'
          ? '已安排本次运行，完成后会通知你。'
          : action === 'delete'
            ? '计划已删除，历史报告保留。'
            : action === 'revoke'
              ? '后台授权已撤销。'
              : plan.enabled
                ? '计划已暂停，已请求停止本期任务。'
                : '计划已恢复。',
      );
    });
  }
  const targetValue =
    draft?.target.kind === 'computer'
      ? draft.target.deviceId + ':' + draft.target.projectId
      : (draft?.target.runtime === 'DPH' ? 'dph:' : 'server:') + (draft?.target.projectId ?? '');
  const targetLabel = (target: Target) =>
    target.kind === 'server'
      ? (target.runtime === 'DPH' ? 'DPH（默认）' : 'Pi（兼容）') +
        (target.projectId
          ? ' / ' +
            (target.runtime === 'DPH' && dph?.projectId === target.projectId
              ? dph.projectName
              : (projects.find((p) => p.id === target.projectId)?.name ?? target.projectId))
          : '')
      : computers.find((c) => c.deviceId === target.deviceId && c.projectId === target.projectId)
        ? (() => {
            const c = computers.find(
              (c) => c.deviceId === target.deviceId && c.projectId === target.projectId,
            )!;
            return c.deviceName + ' / ' + c.projectName;
          })()
        : '固定电脑项目';
  const displayedRuns = showAllRuns
    ? snapshot.runs
    : [...snapshot.runs]
        .sort((a, b) => Number(b.status === 'waiting_user') - Number(a.status === 'waiting_user'))
        .slice(0, 2);
  return (
    <section className="sa-cycles" aria-label="周期计划管理">
      <header className="sa-personal-section-heading">
        <div>
          <h3>周期跟进</h3>
          <p>
            {snapshot.plans.length
              ? `${snapshot.plans.length} 个计划 · ${snapshot.runs.filter((run) => run.status === 'waiting_user').length} 项待确认`
              : '按时整理，结果回到管家。'}
          </p>
        </div>
        <button
          type="button"
          className="sa-personal-action"
          disabled={!signedIn || busy}
          onClick={() => newPlan(templates[0])}
        >
          <Plus size={14} />
          新建计划
        </button>
      </header>
      {!signedIn && <p className="sa-personal-empty">请登录后管理周期计划。</p>}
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
            onClick={() => newPlan(t)}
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
              onClick={() => {
                if (draftDirty) setDiscardConfirm(true);
                else setDraft(null);
              }}
            >
              <X size={16} />
            </button>
          </div>
          {discardConfirm && (
            <div className="sa-cycle-confirm" role="alert">
              <span>放弃未保存修改？</span>
              <div>
                <button
                  type="button"
                  className="sa-personal-action"
                  onClick={() => setDiscardConfirm(false)}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  className="sa-cycle-confirm-danger"
                  onClick={() => {
                    setDraft(null);
                    setDraftDirty(false);
                    setDiscardConfirm(false);
                  }}
                >
                  放弃
                </button>
              </div>
            </div>
          )}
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
                  const c = computers.find((c) => c.deviceId + ':' + c.projectId === value)!;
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
              {goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </label>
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
          <button className="primary" type="submit" disabled={busy}>
            {busy ? '保存中…' : '保存计划'}
          </button>
        </form>
      )}
      <div className="sa-cycle-reports">
        <div className="sa-cycle-reports-heading">
          <h3>最近运行</h3>
          {snapshot.runs.length > 2 && (
            <button
              type="button"
              className="sa-personal-action"
              onClick={() => setShowAllRuns(!showAllRuns)}
            >
              {showAllRuns ? '收起记录' : '查看全部运行'}
            </button>
          )}
        </div>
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
            {run.status === 'waiting_user' && onReturnChat && (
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
        {!snapshot.runs.length && <p className="sa-personal-empty">暂无运行报告。</p>}
      </div>
      <div className="sa-cycle-list">
        <h3 className="sa-cycle-section-title">我的计划</h3>
        {snapshot.plans.map((plan) => (
          <article className="sa-cycle" key={plan.id}>
            <div className="sa-cycle-heading">
              <CalendarClock size={16} />
              <strong>{plan.name}</strong>
              <span className={'sa-cycle-state' + (plan.enabled ? ' enabled' : '')}>
                {plan.enabled ? '已启用' : '已暂停'}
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
            <p className="sa-cycle-next">
              <Clock3 size={13} />
              {plan.enabled
                ? '下次 ' + when(plan.nextRunAt, plan.timezone)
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
            {confirming?.planId === plan.id ? (
              <div className="sa-cycle-confirm" role="alert">
                <span>
                  {confirming.action === 'delete'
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
                    disabled={busy}
                    onClick={() => {
                      const action = confirming.action;
                      setConfirming(null);
                      void change(plan, action);
                    }}
                  >
                    {confirming.action === 'delete' ? '确认删除' : '确认撤销'}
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
                <button type="button" disabled={busy} onClick={() => void change(plan, 'run')}>
                  <Play size={13} />
                  立即运行
                </button>
                <button type="button" disabled={busy} onClick={() => void change(plan, 'pause')}>
                  {plan.enabled ? <Pause size={13} /> : <Play size={13} />}
                  {plan.enabled ? '暂停' : '恢复'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(plan);
                    setDraft(planFields(plan));
                    setDraftDirty(false);
                    setDiscardConfirm(false);
                    setConfirming(null);
                  }}
                >
                  <Pencil size={13} />
                  编辑
                </button>
                <button
                  type="button"
                  className="sa-cycle-danger-trigger"
                  disabled={busy}
                  onClick={() => setConfirming({ planId: plan.id, action: 'delete' })}
                >
                  <Trash2 size={13} />
                  删除
                </button>
                {plan.authorization?.active && (
                  <button
                    type="button"
                    className="sa-cycle-danger-trigger"
                    disabled={busy}
                    onClick={() => setConfirming({ planId: plan.id, action: 'revoke' })}
                  >
                    撤销后台授权
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
      {!snapshot.plans.length && signedIn && !draft && (
        <p className="sa-personal-empty">还没有周期计划。从模板开始，或告诉管家你的跟进安排。</p>
      )}
    </section>
  );
}

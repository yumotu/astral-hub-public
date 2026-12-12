import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bot,
  CalendarDays,
  ChartLine,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Flag,
  Gauge,
  Inbox,
  LayoutGrid,
  ListChecks,
  ListTodo,
  Mail,
  MessageSquareText,
  Repeat2,
  RefreshCw,
  Search,
  Sparkles,
  Timer,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { api } from './data';
import { useBackLayer } from './back-navigation';
import { localAgendaDate, type AgendaItem } from './SuperAgentAgenda';
import { PageSectionPanel } from './PageSectionPanel';
import { ProjectProgressPanel, type CaptureDestination, type OpenProjectCapture } from './ProjectProgressPanel';
import { createProjectEditors } from './project-editors';
import { useMediaQuery } from './use-media-query';
import type { Settings } from './types';

// 工作台的栏目。手机上从右侧的栏目面板里切换，不再在页面顶部占一行。
const VIEWS = [
  { id: 'overview', label: '今日概览', short: '概览', description: '今日重点、统计与时间轴', icon: LayoutGrid },
  { id: 'conversations', label: '对话任务', short: '对话', description: 'Pi / DPH 的会话与运行状态', icon: MessageSquareText },
  { id: 'long', label: '长期任务', short: '长期', description: '多阶段目标与待验收项', icon: Flag },
  { id: 'schedules', label: '定时任务', short: '定时', description: '周期计划与下次触发时间', icon: Clock3 },
  { id: 'finance', label: '资产提醒', short: '资产', description: '持仓、行情与组合提醒', icon: ChartLine },
  { id: 'tasks', label: '所有任务', short: '任务', description: '各来源的待办与状态', icon: ListTodo },
  { id: 'inbox', label: '邮件事项', short: '邮件', description: '待回复邮件与审批提醒', icon: Mail },
] as const;
type View = (typeof VIEWS)[number]['id'];

type TaskStatus = '待确认' | '未开始' | '进行中' | '已完成' | '已逾期' | '失败' | '待核对';
type TaskPriority = '高' | '中' | '低';
type ScheduleTask = {
  id: string;
  title: string;
  type: string;
  sender: string;
  subject: string;
  dueAt: Date;
  status: TaskStatus;
  priority: TaskPriority;
  duration: number;
  confidence: number;
  uncertain?: boolean;
  reply?: boolean;
  tags: string[];
};
type ScheduleMail = {
  id: string;
  sender: string;
  subject: string;
  receivedAt: string;
  snippet: string;
  type: string;
  needsReply?: boolean;
};
type ConversationRun = {
  id: string;
  title: string;
  project: string;
  engine: 'Pi' | 'DPH' | 'Remote';
  origin?: 'server' | 'computer' | 'remote' | 'dph';
  status: '执行中' | '等待回复' | '已完成' | '失败' | '待核对';
  progress: number;
  round: number;
  tools: number;
  updated: string;
  conversationId: string;
  conversationTitle: string;
};
type LongTask = {
  id: string;
  title: string;
  goal: string;
  status: '执行中' | '已暂停' | '待验收' | '已完成' | '失败';
  progress: number;
  step: string;
  steps: string[];
  nextCheck: string;
  engine: 'Pi' | 'DPH';
  conversationId: string | null;
  conversationTitle: string;
};
type ScheduledTask = {
  id: string;
  title: string;
  target: string;
  cadence: string;
  nextRun: string;
  lastRun: string;
  status: '启用' | '已暂停' | '失败';
  action: string;
  conversationId: string | null;
  conversationTitle: string;
  source?: 'personal';
};
type BriefingPlan = { enabled: boolean; cadence: 'daily' | 'weekly'; time: string; timezone: string; nextRunAt: string | null };

function formatTime(value: Date) {
  return value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function formatDay(value: Date) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(value);
  target.setHours(0, 0, 0, 0);
  const days = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  return target.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

/* 统一语义胶囊：颜色只走 info / neutral / success / warning / danger 令牌。 */
const PILL_TONE: Record<string, string> = {
  待办: 'neutral',
  未开始: 'neutral',
  已暂停: 'neutral',
  已读: 'neutral',
  未读: 'neutral',
  进行中: 'info',
  执行中: 'info',
  已完成: 'success',
  启用: 'success',
  需要确认: 'warning',
  待确认: 'warning',
  待验收: 'warning',
  待核对: 'warning',
  待回复: 'warning',
  等待回复: 'warning',
  待处理: 'warning',
  已逾期: 'danger',
  失败: 'danger',
};

function StatusPill({ label }: { label: string }) {
  return <span className="status-pill" data-tone={PILL_TONE[label] || 'neutral'}>{label}</span>;
}

function EnginePill({ engine }: { engine: ConversationRun['engine'] }) {
  return <span className="status-pill" data-tone={engine === 'Pi' ? 'info' : engine === 'Remote' ? 'warning' : 'neutral'}>{engine}</span>;
}

function taskTone(status: TaskStatus) {
  return PILL_TONE[status] || 'neutral';
}

function gainClass(value: number | null | undefined) {
  return value == null || value === 0 ? '' : value > 0 ? 'gain' : 'loss';
}

function money(value: number) {
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatUpdated(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// 发件人「名称 <地址>」只显示名称；没有名称时保留原样。
function senderName(from: string) {
  return /^"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(from)?.[1]?.trim() || from;
}

function PanelHeading({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="mail-schedule-panel-heading">
      <h2>{title}</h2>
      {aside && <div className="mail-schedule-panel-aside">{aside}</div>}
    </div>
  );
}

// 统计卡片的说明：手机上一行放三张卡片，说明用短一些的写法才不折行。
function MetricNote({ desktop, mobile }: { desktop: string; mobile: string }) {
  return (
    <small>
      <span className="mail-schedule-label-desktop">{desktop}</span>
      <span className="mail-schedule-label-mobile">{mobile}</span>
    </small>
  );
}

function ConversationPanel({ ready, runs: allRuns, detailed, onOpenConversation, onViewAll }: { ready: boolean; runs: ConversationRun[]; detailed?: boolean; onOpenConversation: (id: string, title: string, origin?: ConversationRun['origin']) => void; onViewAll?: () => void }) {
  const open = (run: ConversationRun) => run.conversationId && onOpenConversation(run.conversationId, run.conversationTitle, run.origin);
  if (!detailed) {
    const runs = allRuns.slice(0, 3);
    return (
      <section className="mail-schedule-panel workbench-execution-panel">
        <PanelHeading
          title="SuperAgent 动态"
          aside={onViewAll && <button className="text-link" onClick={onViewAll}>全部 <ArrowRight size={14} /></button>}
        />
        <div className="mail-schedule-panel-body">
          <div className="workbench-agent-list">
            {runs.map((run) => (
              <article className="workbench-agent-card" key={run.id}>
                <div className="workbench-agent-head">
                  <EnginePill engine={run.engine} />
                  <button type="button" className="workbench-agent-title" onClick={() => open(run)} disabled={!run.conversationId}>{run.title}</button>
                  <StatusPill label={run.status} />
                </div>
                <div className="workbench-agent-body">
                  <small>{run.project} · {formatUpdated(run.updated)}</small>
                  <span className="workbench-progress-track"><i style={{ width: `${run.progress}%` }} /></span>
                </div>
                <div className="workbench-agent-foot">
                  {/* 状态已由右上角的胶囊表达，这里只在有轮次数据时补充进度说明。 */}
                  <small>{run.round || run.tools ? `第 ${run.round} 轮 · ${run.tools} 次工具调用` : null}</small>
                  {run.conversationId && <button className="text-link" onClick={() => open(run)}>打开对话<ChevronRight size={14} /></button>}
                </div>
              </article>
            ))}
          </div>
          {ready && !runs.length && <div className="mail-schedule-empty"><Bot size={20} /><strong>管家还没有动态</strong><small>委派任务后，进行中、待确认与已完成的动态会出现在这里。</small></div>}
        </div>
      </section>
    );
  }
  return (
    <section className="mail-schedule-panel workbench-execution-panel">
      <PanelHeading title="对话中的任务" aside={<Bot size={18} />} />
      <div className="mail-schedule-panel-body">
        <div className="workbench-conversation-list">
          {allRuns.map((run) => (
            <button key={run.id} className="workbench-conversation-row" onClick={() => open(run)}>
              <EnginePill engine={run.engine} />
              <span className="workbench-conversation-main">
                <strong>{run.title}</strong>
                <small>{run.project} · {formatUpdated(run.updated)}</small>
                <span className="workbench-progress-track"><i style={{ width: `${run.progress}%` }} /></span>
                <small>{run.status} · 第 {run.round} 轮 · {run.tools} 次工具调用</small>
              </span>
              <StatusPill label={run.status} />
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
        {ready && !allRuns.length && <div className="mail-schedule-empty"><Bot size={20} /><strong>没有对话任务</strong><small>在智能助手或 SuperAgent 发起任务后，这里会统一管理。</small></div>}
      </div>
    </section>
  );
}

function LongTasksPanel({ ready, tasks: allTasks, detailed }: { ready: boolean; tasks: LongTask[]; detailed?: boolean }) {
  const tasks = detailed ? allTasks : allTasks.slice(0, 2);
  return (
    <section className="mail-schedule-panel workbench-long-panel">
      <PanelHeading title="长期任务" aside={<Gauge size={18} />} />
      <div className="mail-schedule-panel-body">
        <div className="workbench-long-list">
          {tasks.map((task) => (
            <article className="workbench-long-card" key={task.id}>
              <div className="workbench-long-card-heading">
                <EnginePill engine={task.engine} />
                <div><strong>{task.title}</strong><small>{task.goal}</small></div>
                <StatusPill label={task.status} />
              </div>
              <div className="workbench-long-progress"><span className="workbench-progress-track"><i style={{ width: `${task.progress}%` }} /></span><b>{task.progress}%</b></div>
              <div className="workbench-long-meta"><span><ListChecks size={14} />{task.step}</span><span><Clock3 size={14} />下次检查 {task.nextCheck}</span></div>
              <div className="workbench-long-steps" aria-label="长期任务步骤">
                {task.steps.map((step, index) => <span className={index < Math.round(task.progress / 20) ? 'done' : index === Math.round(task.progress / 20) ? 'current' : ''} key={step}>{index + 1}. {step}</span>)}
              </div>
            </article>
          ))}
        </div>
        {ready && !tasks.length && <div className="mail-schedule-empty"><Gauge size={20} /><strong>还没有长期目标</strong><small>设定一个长期目标，管家会拆解步骤并持续跟进。</small></div>}
      </div>
    </section>
  );
}

function SchedulesPanel({ ready, schedules, detailed, briefing, openBriefing }: {
  ready: boolean; schedules: ScheduledTask[]; detailed?: boolean; briefing?: BriefingPlan | null; openBriefing?: () => void;
}) {
  const items = detailed ? schedules : schedules.slice(0, 2);
  return (
    <section className="mail-schedule-panel workbench-schedule-panel">
      <PanelHeading title="定时任务" aside={<Repeat2 size={18} />} />
      <div className="mail-schedule-panel-body">
        <div className="workbench-schedule-list">
          {briefing && <article className="workbench-schedule-row">
            <span className={`workbench-schedule-icon ${briefing.enabled ? 'active' : ''}`}><Repeat2 size={16} /></span>
            <div className="workbench-schedule-main"><strong>日程与待办简报</strong>
              <small>{briefing.cadence === 'weekly' ? '每周' : '每天'} {briefing.time} · {briefing.timezone}</small>
              <span>下次 {briefing.nextRunAt ? new Date(briefing.nextRunAt).toLocaleString('zh-CN', { timeZone: briefing.timezone }) : '已暂停'}</span>
            </div>
            {openBriefing && <button type="button" className="text-link" onClick={openBriefing}>查看<ChevronRight size={14} /></button>}
          </article>}
          {items.map((schedule) => (
            <article className="workbench-schedule-row" key={schedule.id}>
              <span className={`workbench-schedule-icon ${schedule.status === '启用' ? 'active' : ''}`}><Repeat2 size={16} /></span>
              <div className="workbench-schedule-main"><strong>{schedule.title}</strong><small>{schedule.target} · {schedule.action}</small><span><b>{schedule.cadence}</b> · 下次 {schedule.nextRun} · 上次 {schedule.lastRun}</span></div>
              <StatusPill label={schedule.status} />
              {schedule.source === 'personal' && openBriefing && <button type="button" className="text-link" onClick={openBriefing}>管理<ChevronRight size={14} /></button>}
            </article>
          ))}
          {ready && !items.length && !briefing && <div className="mail-schedule-empty"><Repeat2 size={20} /><strong>暂无周期计划</strong><small>设置周期简报或定时任务后，这里会显示运行状态。</small></div>}
        </div>
        {!briefing && openBriefing && <button type="button" className="text-link workbench-panel-link" onClick={openBriefing}>设置周期简报<ArrowRight size={14} /></button>}
      </div>
    </section>
  );
}

function FinancePanel({ ready, detailed, holdings, summary, marketAreas, onNotice }: { detailed?: boolean; ready: boolean; holdings: any[]; summary: Record<string, unknown>; marketAreas: any[]; onNotice: (value: string) => void }) {
  const dayGain = holdings.reduce((total, holding) => total + (holding.day_gain || 0), 0);
  const total = Number(summary.total_capital || holdings.reduce((sum, holding) => sum + (holding.value || 0), 0));
  return (
    <section className="mail-schedule-panel workbench-finance-panel">
      <PanelHeading title="资产提醒" aside={<Wallet size={18} />} />
      <div className="mail-schedule-panel-body">
        {ready && <><div className="workbench-finance-summary"><div><span>当前总资产</span><strong>¥ {money(total)}</strong></div><div><span>相对昨日</span><strong className={gainClass(dayGain)}>{dayGain > 0 ? '+' : ''}¥ {money(dayGain)}</strong></div></div>
        <div className="workbench-allocation-bar" aria-label="资产配置比例">
          {Object.entries((summary.buckets || {}) as Record<string, unknown>).map(([type, value]) => <span key={type} style={{ width: `${total ? (Number(value) / total) * 100 : 0}%` }} className={`allocation-${type}`} />)}
        </div>
        <div className="workbench-finance-holdings">
          {holdings.slice(0, detailed ? holdings.length : 3).map((holding) => (
            <button key={holding.id} onClick={() => onNotice(`已打开「${holding.name}」的持仓详情。`)}>
              <span><strong>{holding.name}</strong><small>{holding.symbol || '现金'} · {holding.value == null ? '待补价格' : `${money(holding.value)} 元`}</small></span>
              <b className={gainClass(holding.day_gain)}>{holding.day_gain == null ? '—' : `${holding.day_gain > 0 ? '+' : ''}${money(holding.day_gain)}`}</b>
              <ChevronRight size={14} />
            </button>
          ))}
          {ready && !holdings.length && <div className="mail-schedule-empty"><Wallet size={20} /><strong>暂无持仓数据</strong><small>在投资研究页录入或同步持仓后，这里会显示真实账户数据。</small></div>}
        </div>
        </>}
        <div className="workbench-market-areas">{marketAreas.slice(0, detailed ? 5 : 3).map((area) => <span key={area.id}><i className={area.market?.regime || ''} />{area.title} <b className={typeof area.quote?.change_1d === 'number' ? gainClass(area.quote.change_1d) : ''}>{typeof area.quote?.change_1d === 'number' ? `${area.quote.change_1d > 0 ? '+' : ''}${area.quote.change_1d}%` : '—'}</b></span>)}</div>
        <button className="secondary workbench-small-action" onClick={() => onNotice('请从投资研究页查看完整持仓和行情。')}><TrendingUp size={14} />打开投资研究</button>
      </div>
    </section>
  );
}

function realText(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function realDate(value: unknown) {
  const date = value ? new Date(String(value)) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function realStatus(value: unknown): TaskStatus {
  if (value === 'done' || value === 'succeeded' || value === 'completed') return '已完成';
  if (value === 'error' || value === 'failed') return '失败';
  if (value === 'interrupted' || value === 'unknown') return '待核对';
  if (value === 'queued') return '未开始';
  if (value === 'waiting_user') return '待确认';
  if (value === 'running' || value === 'delivering' || value === 'accepted' || value === 'stopping') return '进行中';
  return '未开始';
}

function realProgress(value: unknown, status: TaskStatus) {
  if (typeof value === 'number') return Math.max(0, Math.min(100, value));
  return status === '已完成' ? 100 : status === '进行中' ? 50 : 0;
}

function realWorkbenchData(payload: {
  pi: { tasks?: any[]; conversations?: any[] };
  superagent: { tasks?: any[] };
  goals: { goals?: any[] };
  investment: { holdings?: any[]; summary?: Record<string, unknown>; dashboard?: any; schedules?: any[] };
  mail: { messages?: any[] };
}) {
  const piTasks = payload.pi.tasks || [];
  const superTasks = payload.superagent.tasks || [];
  const conversations = payload.pi.conversations || [];
  const conversationById = new Map(conversations.map((conversation) => [String(conversation.id), conversation]));
  const latestByConversation = new Map<string, any>();
  for (const task of [...piTasks, ...superTasks]) {
    const conversationId = typeof task.conversationId === 'string' ? task.conversationId : '';
    if (!conversationId) continue;
    const previous = latestByConversation.get(conversationId);
    if (!previous || String(previous.updatedAt || previous.createdAt || '') < String(task.updatedAt || task.createdAt || '')) latestByConversation.set(conversationId, task);
  }
  const conversationRuns: ConversationRun[] = [...latestByConversation.entries()].map(([conversationId, task]) => {
    const status = realStatus(task.status);
    const conversation = conversationById.get(conversationId);
    return {
      id: String(task.id),
      title: realText(task.input || task.title, '未命名任务'),
      project: realText(conversation?.projectName || conversation?.projectId, '默认项目'),
      engine: 'Pi',
      status: status === '待确认' ? '等待回复' : status === '失败' ? '失败' : status === '待核对' ? '待核对' : status === '已完成' ? '已完成' : '执行中',
      progress: realProgress(task.progress, status),
      round: Number(task.metrics?.modelTurns || 0),
      tools: Number(task.metrics?.toolCalls || 0),
      updated: realText(task.updatedAt || task.createdAt, '刚刚'),
      conversationId,
      conversationTitle: realText(conversation?.title || task.input, '未命名对话'),
    };
  });
  const delegatedRuns: ConversationRun[] = superTasks.map((task) => {
    const status = realStatus(task.status);
    const runtime = task.runtime === 'DPH' || task.runtime === 'Remote' ? task.runtime : 'Pi';
    return {
      id: 'superagent-' + String(task.id),
      title: realText(task.title || task.input, '未命名委派'),
      project: realText(task.projectId, 'SuperAgent'),
      engine: runtime,
      origin: ['computer', 'remote', 'server', 'dph'].includes(task.origin) ? task.origin : 'server',
      status: status === '待确认' ? '等待回复' : status === '失败' ? '失败' : status === '待核对' ? '待核对' : status === '已完成' ? '已完成' : '执行中',
      progress: realProgress(task.progress, status),
      round: 0,
      tools: 0,
      updated: realText(task.updatedAt || task.createdAt, '刚刚'),
      conversationId: typeof task.conversationId === 'string' ? task.conversationId : '',
      conversationTitle: realText(task.title || task.input, '委派任务'),
    };
  });
  const tasks: ScheduleTask[] = piTasks.map((task) => {
    const status = realStatus(task.status);
    return {
      id: String(task.id),
      title: realText(task.input, '未命名任务'),
      type: '对话任务',
      sender: 'Pi',
      subject: realText(task.input, '对话任务'),
      dueAt: realDate(task.finishedAt || task.createdAt),
      status,
      priority: status === '进行中' ? '高' : '中',
      duration: Math.max(1, Math.round(Number(task.metrics?.responseMs || 0) / 60000)),
      confidence: 1,
      reply: status === '待确认',
      tags: ['对话', realText(task.projectId, '默认项目')],
    };
  });
  const longTasks: LongTask[] = (payload.goals.goals || []).map((goal) => {
    const steps = Array.isArray(goal.steps) ? goal.steps : [];
    const done = steps.filter((step: any) => step.status === 'done').length;
    const progress = steps.length ? Math.round((done / steps.length) * 100) : goal.status === 'completed' ? 100 : 0;
    const status = goal.status === 'completed' || goal.status === 'archived' ? '已完成' : goal.status === 'paused' ? '已暂停' : '执行中';
    return {
      id: String(goal.id),
      title: realText(goal.title, '未命名目标'),
      goal: realText(goal.description, '未填写目标说明'),
      status,
      progress,
      step: realText(steps.find((step: any) => step.status === 'active')?.title, status === '已完成' ? '已完成' : '等待下一步'),
      steps: steps.map((step: any) => realText(step.title, '步骤')),
      nextCheck: status === '已完成' ? '无需检查' : '由目标执行器安排',
      engine: 'Pi',
      conversationId: null,
      conversationTitle: '目标详情',
    };
  });
  const schedules: ScheduledTask[] = (payload.investment.schedules || []).map((schedule) => {
    const interval = Number(schedule.interval_minutes || 0);
    const cadence = interval >= 1440 ? '每 ' + Math.round(interval / 1440) + ' 天' : interval >= 60 ? '每 ' + Math.round(interval / 60) + ' 小时' : '每 ' + (interval || 30) + ' 分钟';
    return {
      id: String(schedule.id),
      title: schedule.kind === 'investment_refresh' ? '刷新持仓与相对昨日盈亏' : realText(schedule.kind, '定时计划'),
      target: '投资研究',
      cadence,
      nextRun: realText(schedule.next_run_at, '待安排'),
      lastRun: realText(schedule.last_run_at, '尚未运行'),
      status: schedule.enabled ? '启用' : '已暂停',
      action: '读取当前账号持仓并生成研究提醒',
      conversationId: null,
      conversationTitle: '投资研究',
    };
  });
  const mails: ScheduleMail[] = (payload.mail.messages || []).map((message) => ({
    id: String(message.uid),
    sender: senderName(realText(message.from, '未知发件人')),
    subject: realText(message.subject, '(无主题)'),
    receivedAt: formatUpdated(realText(message.date, '—')),
    snippet: realText(message.subject, '(无主题)'),
    type: message.seen ? '已读邮件' : '未读邮件',
    needsReply: !message.seen,
  }));
  return {
    tasks,
    mails,
    conversationRuns: [...conversationRuns, ...delegatedRuns].sort((a, b) => b.updated.localeCompare(a.updated)),
    longTasks,
    schedules,
    holdings: payload.investment.holdings || [],
    summary: payload.investment.summary || {},
    marketAreas: Array.isArray(payload.investment.dashboard?.market_areas) ? payload.investment.dashboard.market_areas : [],
  };
}

// A retained navigation prop must not reopen a closed receipt, even after a tab remount.
// Another click creates a fresh object, including for the same record.
const consumedCaptures = new WeakSet<CaptureDestination>();

// A source owns its request. Retrying a failed mailbox must not refresh unrelated
// tasks, restart subscriptions or replace a locally completed todo.
function useSource<T>(account: Settings, label: string, route: string | null, list?: string) {
  const path = account.sessionToken || account.token ? route : null;
  const [result, setResult] = useState<{ account: Settings; data?: T; failed: boolean }>();
  // A fresh workbench read starts a new batch. In particular, do not request the
  // previous mailbox's messages until the account lookup succeeds again.
  const current = path && result?.account === account ? result : undefined;
  const data = current?.data;
  const failed = !!current?.failed;
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<T>(account, path, undefined, 'GET', false, { fresh: true, signal })
      .then(value => {
        if (signal.aborted) return;
        if (!value || typeof value !== 'object' || (list && !Array.isArray(Reflect.get(value, list))))
          throw new Error('数据源返回格式不完整。');
        setResult({ account, data: value, failed: false });
      })
      .catch(() => { if (!signal.aborted) setResult({ account, failed: true }); })
      .finally(() => { if (!signal.aborted) setRetrying(false); });
    return () => controller.abort();
  }, [account, path, list, attempt]);
  return {
    label, data, failed, retrying, ready: !path || data !== undefined,
    update(change: (previous: T) => T) {
      setResult(previous => previous?.account === account && previous.data !== undefined
        ? { ...previous, data: change(previous.data) } : previous);
    },
    retry() {
      if (!failed || retrying) return;
      setRetrying(true);
      setAttempt(n => n + 1);
    },
  };
}

type WorkbenchProps = {
  initialCapture?: CaptureDestination;
  openExplore?: OpenProjectCapture;
  editorStore?: ReturnType<typeof createProjectEditors>;
  settings: Settings;
  openMail: () => void;
  openConversation?: (id: string, title: string, origin?: ConversationRun['origin']) => void;
  openPersonal?: (tab: 'agenda' | 'briefings', agendaItemId?: string) => void;
};

export function MailSchedulePage(props: WorkbenchProps) {
  const { url, sessionToken, token } = props.settings;
  return <AccountWorkbench key={JSON.stringify([url, sessionToken || token, !!sessionToken])} {...props} />;
}

function AccountWorkbench({ settings, openMail, openConversation, openPersonal, initialCapture, editorStore, openExplore }: WorkbenchProps) {
  const [view, setView] = useState<View>('overview');
  const shortViewport = useMediaQuery('(max-height: 640px)');
  const compactFirstScreen = shortViewport && !!window.astralDesktop;
  const [{ account, refreshId }, setBatch] = useState({ account: settings, refreshId: 0 });
  const signedIn = !!(account.sessionToken || account.token);
  const pi = useSource<{ tasks: any[] }>(account, '助手任务', '/pi/tasks', 'tasks');
  const conversations = useSource<{ conversations: any[] }>(account, '会话列表', '/pi/conversations', 'conversations');
  const superagent = useSource<{ tasks: any[] }>(account, '委派任务', '/superagent/tasks', 'tasks');
  const goals = useSource<{ goals: any[] }>(account, '长期目标', '/goals', 'goals');
  const investment = useSource<{ holdings: any[]; summary?: Record<string, unknown> }>(account, '持仓', '/investment/holdings', 'holdings');
  const dashboard = useSource<Record<string, unknown>>(account, '行情', '/investment/dashboard?risk_profile=balanced');
  const investmentPlans = useSource<{ schedules: any[] }>(account, '投研计划', '/investment/schedules', 'schedules');
  const mailbox = useSource<{ account?: unknown }>(account, '邮箱账号', '/mail/account');
  const inbox = useSource<{ messages: any[] }>(account, '收件箱摘要',
    mailbox.data?.account ? '/mail/messages?mailbox=INBOX&limit=8' : null, 'messages');
  const agenda = useSource<{ items: AgendaItem[] }>(account, '日程与待办', account.sessionToken ? '/superagent/agenda' : null, 'items');
  const briefing = useSource<{ schedule: BriefingPlan | null }>(account, '每日简报', account.sessionToken ? '/superagent/briefing' : null);
  const cycles = useSource<{ plans: import('./SuperAgentCycles').CyclePlan[] }>(account, '周期计划',
    account.sessionToken ? '/superagent/cycles' : null, 'plans');
  const sources = [pi, conversations, superagent, goals, investment, dashboard, investmentPlans, mailbox, inbox, agenda, briefing, cycles];
  const failures = sources.filter(source => source.failed);
  const loading = sources.some(source => !source.ready && !source.failed);
  const dataError = !signedIn || failures.length > 0;
  const mailReady = signedIn && mailbox.ready && inbox.ready;
  const scheduleReady = signedIn && cycles.ready && briefing.ready && investmentPlans.ready;
  const timelineReady = signedIn && pi.ready && agenda.ready;
  const conversationReady = signedIn && pi.ready && superagent.ready && conversations.ready;
  const mapped = useMemo(() => realWorkbenchData({
    pi: { tasks: pi.data?.tasks, conversations: conversations.data?.conversations },
    superagent: superagent.data ?? {}, goals: goals.data ?? {},
    investment: { ...investment.data, dashboard: dashboard.data, schedules: investmentPlans.data?.schedules },
    mail: inbox.data ?? {},
  }), [pi.data, conversations.data, superagent.data, goals.data, investment.data, dashboard.data, investmentPlans.data, inbox.data]);
  const { mails, longTasks, conversationRuns, holdings, summary: investmentSummary, marketAreas } = mapped;
  const [completed, setCompleted] = useState<Set<string>>(() => new Set());
  const tasks = useMemo(() => mapped.tasks.map(task => completed.has(task.id)
    ? { ...task, status: '已完成' as const } : task), [mapped.tasks, completed]);
  const personalAgenda = agenda.data?.items ?? [];
  const briefingSchedule = briefing.data?.schedule ?? null;
  const [busyAgenda, setBusyAgenda] = useState<string | null>(null);
  const cyclePlans: ScheduledTask[] = (cycles.data?.plans ?? []).map(plan => ({
    id: plan.id, title: plan.name, target: plan.target.kind === 'computer' ? '固定电脑项目' : plan.target.runtime==='DPH' ? 'DPH' : 'Pi（兼容）',
    cadence: (plan.cadence === 'once' ? '一次性' : plan.cadence === 'weekly' ? '每周' : '每天') + ' ' + plan.time,
    nextRun: plan.nextRunAt ? new Date(plan.nextRunAt).toLocaleString('zh-CN', { timeZone: plan.timezone }) : '—',
    lastRun: plan.activeRunId ? '本期进行中' : '查看报告', status: plan.enabled ? '启用' : '已暂停',
    action: plan.authorization?.active ? '后台授权有效' : plan.target.kind === 'computer' && plan.target.access === 'edit' ? '执行前核对后台授权' : '每期独立 subagent',
    conversationId: plan.conversationId, conversationTitle: plan.name, source: 'personal',
  }));
  const schedules = [...cyclePlans, ...mapped.schedules];
  const [selectedTask, setSelectedTask] = useState<ScheduleTask | null>(null);
  const [drawerLeaving, setDrawerLeaving] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const drawerOpener = useRef<HTMLButtonElement>(null);
  const drawerOpen = selectedTask !== null;
  const captureScope = useMemo(() => ({}), [settings.url, settings.sessionToken]);
  const projectEditors = useMemo(() => editorStore ?? createProjectEditors(), [editorStore, settings.url, settings.sessionToken]);
  const [capture, setCapture] = useState(() =>
    initialCapture && !consumedCaptures.has(initialCapture)
      ? { scope: captureScope, target: initialCapture } : undefined,
  );
  useLayoutEffect(() => {
    if (!initialCapture || consumedCaptures.has(initialCapture)) return;
    consumedCaptures.add(initialCapture);
    setView('overview');
    setDrawerLeaving(false);
    setSelectedTask(null);
    setCapture({ scope: captureScope, target: initialCapture });
  }, [initialCapture, captureScope]);

  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  /* 抽屉退场：只播 transform/opacity，结束后再卸载；reduced-motion 由全局兜底瞬时完成。 */
  useEffect(() => {
    if (!drawerLeaving) return;
    const timer = window.setTimeout(() => {
      setSelectedTask(null);
      setDrawerLeaving(false);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [drawerLeaving]);

  useBackLayer(drawerOpen, closeDrawer, 60);
  useEffect(() => {
    if (drawerOpen) {
      drawer.current?.focus({ preventScroll: true });
    } else if (drawerOpener.current) {
      drawerOpener.current.focus({ preventScroll: true });
      drawerOpener.current = null;
    }
  }, [drawerOpen]);

  function openDrawer(task: ScheduleTask, opener: HTMLButtonElement) {
    drawerOpener.current = opener;
    setSelectedTask(task);
  }

  function closeDrawer() {
    if (!drawerLeaving) setDrawerLeaving(true);
  }

  function handleDrawerKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
      return;
    }
    if (event.key !== 'Tab') return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
      .filter((button) => button.getClientRects().length > 0);
    const first = buttons[0];
    const last = buttons.at(-1);
    const focused = document.activeElement;
    if (event.shiftKey ? focused === first || focused === drawer.current : focused === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  const filteredTasks = useMemo(
    () =>
      tasks.filter((task) =>
        `${task.title}${task.type}${task.sender}${task.tags.join('')}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
    [query, tasks],
  );
  const todayTasks = tasks.filter((task) => task.dueAt.toDateString() === new Date().toDateString());
  const todayAgenda = personalAgenda.filter((item) => item.date === localAgendaDate());
  const timeline = [
    ...todayTasks.map((task) => ({ id: 'task-' + task.id, time: formatTime(task.dueAt), title: task.title,
      type: task.type, done: task.status === '已完成', statusLabel: task.status as string,
      open: (opener: HTMLButtonElement) => openDrawer(task, opener) })),
    ...todayAgenda.map((item) => ({ id: 'agenda-' + item.id, time: item.time || '全天', title: item.title,
      type: item.kind === 'event' ? '个人日程' : '个人待办', done: item.done, statusLabel: item.done ? '已完成' : '待办',
      open: openPersonal && (() => openPersonal('agenda', item.id)) })),
  ].sort((a, b) => (a.time === '全天' ? '' : a.time).localeCompare(b.time === '全天' ? '' : b.time));
  const today = localAgendaDate();
  const weekEnd = new Date();
  weekEnd.setDate(weekEnd.getDate() + 6);
  const upcoming = [
    ...tasks.filter(task => task.status !== '已完成').map(task => ({ id: 'task-' + task.id, title: task.title,
      date: localAgendaDate(task.dueAt), time: formatTime(task.dueAt), source: task.type,
      open: (opener: HTMLButtonElement) => openDrawer(task, opener) })),
    ...personalAgenda.filter(item => !item.done && item.date).map(item => ({ id: 'agenda-' + item.id,
      title: item.title, date: item.date!, time: item.time || '全天', source: item.kind === 'todo' ? '个人待办' : '个人日程',
      open: () => openPersonal?.('agenda', item.id) })),
  ].filter(item => item.date >= today && item.date <= localAgendaDate(weekEnd))
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  const personalTodos = personalAgenda.filter(item => item.kind === 'todo' &&
    (item.title + item.notes + '个人待办').toLowerCase().includes(query.trim().toLowerCase()));
  const replyCount = tasks.filter((task) => task.reply && task.status !== '已完成').length;
  const overdueCount = tasks.filter((task) => task.status === '已逾期').length +
    personalAgenda.filter(item => item.kind === 'todo' && !item.done && item.date && item.date < today).length;
  const activeConversationCount = conversationRuns.filter((run) => run.status !== '已完成').length;
  const activeLongTaskCount = longTasks.filter((task) => task.status === '执行中').length;
  const enabledScheduleCount = schedules.filter((schedule) => schedule.status === '启用').length + Number(!!briefingSchedule?.enabled);
  const pausedScheduleCount = schedules.filter((schedule) => schedule.status === '已暂停').length + Number(briefingSchedule?.enabled === false);
  const openBriefing = openPersonal && (() => openPersonal('briefings'));
  // 栏目面板里各项右侧的数量；没有明确数量的栏目不显示。
  const sectionCounts: Partial<Record<View, number>> = {
    overview: timelineReady ? timeline.filter((item) => !item.done).length : undefined,
    conversations: conversationReady ? activeConversationCount : undefined,
    long: goals.ready ? activeLongTaskCount : undefined,
    schedules: scheduleReady ? enabledScheduleCount : undefined,
    tasks: pi.ready ? tasks.filter((task) => task.status !== '已完成').length : undefined,
    inbox: mailReady ? mails.filter((mail) => mail.needsReply || mail.type === '未读邮件').length : undefined,
  };

  async function togglePersonalTodo(item: AgendaItem) {
    if (busyAgenda) return;
    setBusyAgenda(item.id);
    try {
      const { item: next } = await api<{ item: AgendaItem }>(settings, '/superagent/agenda/' + item.id,
        { revision: item.revision, done: !item.done }, 'PATCH');
      agenda.update(current => ({ items: current.items.map(value => value.id === next.id ? next : value) }));
      window.dispatchEvent(new Event('astral:agenda-changed'));
      setNotice(next.done ? '已完成待办，日历和简报会同步更新。' : '已恢复待办。');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '待办更新失败，请刷新后重试。');
    } finally { setBusyAgenda(null); }
  }

  function completeTask(id: string) {
    setCompleted(current => new Set(current).add(id));
    setSelectedTask((current) => (current?.id === id ? { ...current, status: '已完成' } : current));
    setNotice('已在当前工作台标记完成；原始任务状态仍由对应插件管理。');
  }

  function openTargetConversation(id: string, title: string, origin?: ConversationRun['origin']) {
    if (openConversation) openConversation(id, title, origin);
    else setNotice(`已选择「${title}」作为目标对话。`);
  }

  const overviewMetrics = (
    <section className="mail-schedule-metrics workbench-metrics" aria-label="工作台摘要">
      <article>
        <span>今天待处理</span>
        <strong>{timelineReady ? timeline.filter((item) => !item.done).length : '—'}</strong>
        <MetricNote desktop="按截止时间排序" mobile="按截止时间" />
      </article>
      <article>
        <span>对话执行中</span>
        <strong>{conversationReady ? activeConversationCount : '—'}</strong>
        <MetricNote desktop="Pi / DPH 统一管理" mobile="Pi / DPH" />
      </article>
      <article>
        <span>长期目标</span>
        <strong>{goals.ready ? activeLongTaskCount : '—'}</strong>
        {goals.ready && <small>{longTasks.filter(task => task.status === '待验收').length} 项待验收</small>}
      </article>
      <article>
        <span>定时计划</span>
        <strong>{scheduleReady ? enabledScheduleCount : '—'}</strong>
        {scheduleReady && <small>{pausedScheduleCount} 项已暂停</small>}
      </article>
      <article>
        <span>未来 7 天</span>
        <strong>{timelineReady ? upcoming.length : '—'}</strong>
        <MetricNote desktop="日程与任务合并" mobile="日程与任务" />
      </article>
      <article className={overdueCount ? 'is-danger' : ''}>
        <span>需要回复</span>
        <strong>{pi.ready ? replyCount : '—'}</strong>
        {timelineReady && <small>{overdueCount ? `${overdueCount} 项逾期` : '暂无逾期'}</small>}
      </article>
    </section>
  );

  return (
    <div className="mail-schedule-page">
      <header className="mail-schedule-heading">
        <div className="mail-schedule-heading-copy">
          <h1>工作台</h1>
        </div>
        <div className="mail-schedule-heading-actions">
          <button className="secondary" onClick={() => {
            setBatch({ account: { ...settings }, refreshId: refreshId + 1 });
            setNotice('');
          }} disabled={loading || !!busyAgenda || failures.some(source => source.retrying)}>
            <RefreshCw size={16} className={loading ? 'spin' : ''} />
            {loading ? '读取中…' : <>
              <span className="mail-schedule-label-desktop">刷新真实数据</span>
              <span className="mail-schedule-label-mobile">刷新</span>
            </>}
          </button>
          <button className="primary" onClick={() => setView('conversations')}>
            <CheckCircle2 size={16} />
            <span className="mail-schedule-label-desktop">查看运行中的任务</span>
            <span className="mail-schedule-label-mobile">运行中的任务 {conversationReady ? activeConversationCount : '—'}</span>
          </button>
        </div>
      </header>

      <div className="mail-schedule-live-banner" data-state={dataError ? 'partial' : loading ? 'loading' : 'ready'}>
        <span className="mail-schedule-live-dot" aria-hidden="true" />
        <span role="status" title="工作台不会生成合成任务，读取失败时可单独重试。">
          {dataError ? '部分数据源暂不可用' : loading ? '正在读取账号数据…' : '当前账号数据'}
        </span>
        <button className="text-link" onClick={openMail}>
          打开邮件插件 <ArrowRight size={14} />
        </button>
      </div>
      {!signedIn && <p className="workbench-sources" role="alert">请先登录账号，工作台才会读取真实数据。</p>}
      {!!failures.length && (
        <details className="workbench-sources">
          <summary>
            <span role="alert"><span>部分真实数据暂时不可用</span>（{failures.length}）</span>
            <span>查看并重试</span>
          </summary>
          <div>
            {failures.map(source => (
              <button type="button" className="secondary" key={source.label} disabled={source.retrying}
                aria-label={'重新读取' + source.label} onClick={source.retry}>
                <RefreshCw size={14} aria-hidden="true" />
                {source.label}{source.retrying && ' · 正在读取'}
              </button>
            ))}
          </div>
        </details>
      )}

      <PageSectionPanel
        title="工作台栏目"
        trigger={VIEWS.find((item) => item.id === view)?.label ?? '今日概览'}
        sections={VIEWS.map(({ id, label, description, icon: Icon }) => ({
          id,
          label,
          description,
          icon: <Icon size={19} aria-hidden="true" />,
          ...(sectionCounts[id] === undefined ? {} : { count: sectionCounts[id] }),
        }))}
        active={view}
        onSelect={(id) => setView(id as View)}
      />

      <nav className="mail-schedule-tabs" aria-label="工作台视图">
        {VIEWS.map(({ id, label, short: mobileLabel }) => (
          <button
            key={id}
            className={view === id ? 'active' : ''}
            onClick={() => setView(id)}
            aria-pressed={view === id}
          >
            <span className="mail-schedule-tab-desktop">{label}</span>
            <span className="mail-schedule-tab-mobile">{mobileLabel}</span>
          </button>
        ))}
      </nav>

      {view === 'overview' ? (
        <>
          {compactFirstScreen ? (
            <details className="workbench-summary">
              <summary>工作台统计</summary>
              {overviewMetrics}
            </details>
          ) : overviewMetrics}
          <ProjectProgressPanel settings={settings} editorStore={projectEditors} refreshId={refreshId} compactFirstScreen={compactFirstScreen}
            destination={capture?.scope === captureScope ? capture.target : undefined}
            onCloseDestination={() => setCapture(undefined)} onOpenExplore={openExplore} />

          <div className="workbench-screen-grid">
            <section className="mail-schedule-panel mail-schedule-timeline-panel">
              <PanelHeading
                title="今日时间轴"
                aside={<span className="mail-schedule-date-label">{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })}</span>}
              />
              <div className="mail-schedule-panel-body">
                <div className="mail-schedule-timeline">
                  {timeline.map((item) => (
                    <button
                      type="button"
                      className={`mail-schedule-timeline-row ${item.done ? 'done' : ''}`}
                      key={item.id}
                      onClick={(event) => item.open?.(event.currentTarget)}
                      disabled={!item.open}
                    >
                      <time>{item.time}</time>
                      <span className="mail-schedule-timeline-marker" aria-hidden="true">
                        {item.done ? <Check size={12} /> : <i />}
                      </span>
                      <span className="mail-schedule-timeline-copy">
                        <strong>{item.title}</strong>
                        <small>{item.type}</small>
                      </span>
                      <StatusPill label={item.done ? '已完成' : item.statusLabel} />
                    </button>
                  ))}
                </div>
                {timelineReady && !timeline.length && <div className="mail-schedule-empty"><CalendarDays size={20} /><strong>今天暂无安排</strong><small>添加日程或待办后，这里会按时间排序展示。</small></div>}
                {openPersonal && <div className="mail-schedule-panel-actions">
                  <button className="secondary" onClick={() => openPersonal('agenda')}><CalendarDays size={15} />日程与待办</button>
                  <button className="secondary" onClick={() => openPersonal('briefings')}><Repeat2 size={15} />周期简报</button>
                </div>}
              </div>
            </section>

            <section className="mail-schedule-panel mail-schedule-mail-panel">
              <PanelHeading
                title="邮件待办"
                aside={<button className="text-link" onClick={() => setView('inbox')}>查看收件箱 <ArrowRight size={14} /></button>}
              />
              <div className="mail-schedule-panel-body">
                <div className="mail-schedule-mail-list">
                  {mails.slice(0, 4).map((mail) => (
                    <button key={mail.id} className="mail-schedule-mail-row" onClick={() => setView('inbox')}>
                      <span className="mail-schedule-mail-icon"><Mail size={17} /></span>
                      <span className="mail-schedule-mail-main">
                        <strong>{mail.subject}</strong>
                        <small><span className="mail-schedule-mail-sender">{mail.sender}</span><span className="mail-schedule-mail-time"> · {mail.receivedAt}</span></small>
                        {/* 列表接口没有正文预览，摘要与主题相同时不再重复一行。 */}
                        {mail.snippet !== mail.subject && <span>{mail.snippet}</span>}
                      </span>
                      <StatusPill label={mail.needsReply ? '待回复' : mail.type === '未读邮件' ? '未读' : '已读'} />
                    </button>
                  ))}
                </div>
                {mailReady && !mails.length && <div className="mail-schedule-empty"><Mail size={20} /><strong>没有可展示的邮件事项</strong><small>配置邮箱后，工作台会读取当前账号的收件箱摘要。</small></div>}
              </div>
            </section>

            <ConversationPanel ready={conversationReady} runs={conversationRuns} onOpenConversation={openTargetConversation} onViewAll={() => setView('conversations')} />
          </div>

          <div className="workbench-overview-grid">
            <section className="mail-schedule-panel mail-schedule-risk-panel">
              <PanelHeading title="需要留意" aside={<AlertTriangle size={18} />} />
              <div className="mail-schedule-panel-body">
                <div className="mail-schedule-risk-list">
                  {tasks
                    .filter((task) => task.status === '待确认' || task.uncertain || task.status === '已逾期')
                    .slice(0, 4)
                    .map((task) => (
                      <button key={task.id} onClick={(event) => openDrawer(task, event.currentTarget)}>
                        <span className="mail-schedule-risk-dot" data-tone={taskTone(task.status)} />
                        <span>
                          <strong>{task.title}</strong>
                          <small>
                            {task.status === '已逾期' ? '已逾期 · 需要处理' : task.uncertain ? '时间不明确 · 请确认' : '待回复确认'}
                          </small>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                </div>
                {pi.ready && !tasks.some((task) => task.status === '待确认' || task.uncertain || task.status === '已逾期') && (
                  <div className="mail-schedule-empty"><CheckCircle2 size={20} /><strong>暂时没有需要留意的事</strong><small>逾期、待确认的任务会汇总到这里。</small></div>
                )}
                <div className="mail-schedule-confidence">
                  <Sparkles size={15} />
                  {timelineReady ? <span>当前账号共有 {tasks.length} 项对话任务和 {personalAgenda.filter(item => item.kind === 'todo' && !item.done).length} 项未完成待办</span> : <span>任务和待办尚未全部加载</span>}
                </div>
              </div>
            </section>

            <section className="mail-schedule-panel mail-schedule-upcoming-panel">
              <PanelHeading
                title="未来 7 天"
                aside={<button className="text-link" onClick={() => setView('tasks')}>查看全部 <ArrowRight size={14} /></button>}
              />
              <div className="mail-schedule-panel-body">
                <div className="mail-schedule-upcoming-list">
                  {upcoming.slice(0, 5).map((item) => (
                    <button key={item.id} className="mail-schedule-upcoming-row" onClick={(event) => item.open(event.currentTarget)}>
                      <span className="mail-schedule-upcoming-date">
                        <b>{item.date.slice(5)}</b>
                        <small>{item.time}</small>
                      </span>
                      <span className="mail-schedule-upcoming-main">
                        <strong>{item.title}</strong>
                        <small>{item.source}</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
                </div>
                {timelineReady && !upcoming.length && <div className="mail-schedule-empty"><CalendarDays size={20} /><strong>未来 7 天暂无安排</strong><small>新建日程或任务后会出现在这里。</small></div>}
              </div>
            </section>
          </div>

          <div className="workbench-overview-grid">
            <LongTasksPanel ready={goals.ready} tasks={longTasks} />
            <SchedulesPanel ready={scheduleReady} schedules={schedules} briefing={briefingSchedule} openBriefing={openBriefing} />
          </div>
          <FinancePanel ready={investment.ready} holdings={holdings} summary={investmentSummary} marketAreas={marketAreas} onNotice={setNotice} />
        </>
      ) : view === 'conversations' ? (
        <ConversationPanel ready={conversationReady} runs={conversationRuns} detailed onOpenConversation={openTargetConversation} />
      ) : view === 'long' ? (
        <LongTasksPanel ready={goals.ready} tasks={longTasks} detailed />
      ) : view === 'schedules' ? (
        <SchedulesPanel ready={scheduleReady} schedules={schedules} detailed briefing={briefingSchedule} openBriefing={openBriefing} />
      ) : view === 'finance' ? (
        <FinancePanel ready={investment.ready} detailed holdings={holdings} summary={investmentSummary} marketAreas={marketAreas} onNotice={setNotice} />
      ) : view === 'tasks' ? (
        <section className="mail-schedule-panel mail-schedule-all-tasks">
          <PanelHeading
            title="所有任务"
            aside={(
              <label className="mail-schedule-search">
                <Search size={15} aria-hidden="true" />
                <input aria-label="搜索任务、类型或来源" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务、类型或来源" />
              </label>
            )}
          />
          <div className="mail-schedule-panel-body">
            <div className="mail-schedule-task-list">
              {personalTodos.map(item => <div className="mail-schedule-task-row" key={'agenda-' + item.id}>
                <button type="button" className={`mail-schedule-task-check ${item.done ? 'checked' : ''}`}
                  aria-label={(item.done ? '恢复待办 ' : '完成待办 ') + item.title} disabled={!!busyAgenda}
                  onClick={() => void togglePersonalTodo(item)}>{item.done && <Check size={14} />}</button>
                <button type="button" className="mail-schedule-task-main" onClick={() => openPersonal?.('agenda', item.id)} disabled={!openPersonal}>
                  <strong>{item.title}</strong><small>个人待办{item.notes ? ' · ' + item.notes : ''}</small>
                </button>
                <span className="mail-schedule-task-due"><b>{item.date || '未排期'}</b><small>{item.time || ''}</small></span>
                <StatusPill label={item.done ? '已完成' : item.date && item.date < today ? '已逾期' : '未开始'} />
                <ChevronRight size={16} />
              </div>)}
              {filteredTasks.map((task) => (
                <div className="mail-schedule-task-row" key={task.id}>
                  <button
                    className={`mail-schedule-task-check ${task.status === '已完成' ? 'checked' : ''}`}
                    aria-label={task.status === '已完成' ? `恢复任务 ${task.title}` : `完成任务 ${task.title}`}
                    onClick={() => completeTask(task.id)}
                  >
                    {task.status === '已完成' && <Check size={14} />}
                  </button>
                  <button className="mail-schedule-task-main" onClick={(event) => openDrawer(task, event.currentTarget)}>
                    <strong>{task.title}</strong>
                    <small>{task.type} · {task.sender} · {task.duration} 分钟</small>
                  </button>
                  <span className="mail-schedule-task-due"><b>{formatDay(task.dueAt)}</b><small>{formatTime(task.dueAt)}</small></span>
                  <StatusPill label={task.status} />
                  <ChevronRight size={16} />
                </div>
              ))}
              {timelineReady && !filteredTasks.length && !personalTodos.length && <div className="mail-schedule-empty"><ListChecks size={20} /><strong>没有匹配的任务</strong><small>当前账号还没有任务或待办。</small></div>}
            </div>
          </div>
        </section>
      ) : (
        <section className="mail-schedule-panel mail-schedule-inbox">
          <PanelHeading
            title="邮件事项"
            aside={<span className="mail-schedule-inbox-count"><Inbox size={15} /> {mailReady ? `${mails.length} 封邮件事项` : '收件箱摘要未加载'}</span>}
          />
          <div className="mail-schedule-panel-body">
            <div className="mail-schedule-mail-list expanded">
              {mails.map((mail) => (
                <button key={mail.id} className="mail-schedule-mail-row" onClick={openMail}>
                  <span className="mail-schedule-mail-icon"><Mail size={17} /></span>
                  <span className="mail-schedule-mail-main">
                    <strong>{mail.subject}</strong>
                    <small>{mail.sender} · {mail.receivedAt} · {mail.type}</small>
                    {mail.snippet !== mail.subject && <span>{mail.snippet}</span>}
                  </span>
                  {mail.needsReply ? <StatusPill label="待回复" /> : <span className="mail-schedule-mail-open">查看</span>}
                </button>
              ))}
              {mailReady && !mails.length && <div className="mail-schedule-empty"><Mail size={20} /><strong>没有可展示的邮件事项</strong><small>配置邮箱后，工作台会读取当前账号的收件箱摘要。</small></div>}
            </div>
            <div className="mail-schedule-inbox-note"><MessageSquareText size={15} /> 这里显示当前账号邮箱摘要；打开邮件插件可查看正文和执行操作。</div>
          </div>
        </section>
      )}

      {notice && <div className="mail-schedule-inline-notice" role="status">{notice}</div>}
      {selectedTask && (
        <div className={`mail-schedule-drawer-backdrop${drawerLeaving ? ' is-leaving' : ''}`} role="presentation" onClick={closeDrawer}>
          <aside
            ref={drawer}
            tabIndex={-1}
            className={`mail-schedule-task-drawer${drawerLeaving ? ' is-leaving' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-label="任务详情"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={handleDrawerKeyDown}
          >
            <header className="mail-schedule-drawer-head">
              <button className="secondary mail-schedule-drawer-back" onClick={closeDrawer}><ArrowLeft size={15} />返回</button>
              <div className="mail-schedule-drawer-title">
                <h2>{selectedTask.title}</h2>
              </div>
              <button className="icon-btn" aria-label="关闭任务详情" onClick={closeDrawer}><X size={18} /></button>
            </header>
            <div className="mail-schedule-drawer-body">
              <div className="mail-schedule-task-drawer-meta">
                <StatusPill label={selectedTask.status} />
                <span>{selectedTask.type}</span>
                <span>{selectedTask.priority}优先级</span>
              </div>
              <dl>
                <div><dt><CalendarDays size={15} />截止时间</dt><dd>{selectedTask.uncertain ? '时间不明确，等待确认' : `${formatDay(selectedTask.dueAt)} ${formatTime(selectedTask.dueAt)}`}</dd></div>
                <div><dt><Timer size={15} />预计耗时</dt><dd>{selectedTask.duration} 分钟</dd></div>
                <div><dt><Sparkles size={15} />AI 置信度</dt><dd>{Math.round(selectedTask.confidence * 100)}%</dd></div>
                <div><dt><Mail size={15} />来源邮件</dt><dd>{selectedTask.subject}</dd></div>
              </dl>
              <div className="mail-schedule-task-drawer-source"><strong>下一步</strong><p>{selectedTask.uncertain ? '原邮件只有“本周内”这类模糊时间，先打开邮件确认后再排入时间轴。' : '建议预留准备和检查时间，完成后回到此处标记任务。'}</p></div>
            </div>
            <footer className="mail-schedule-task-drawer-actions">
              <button className="secondary" onClick={openMail}><Mail size={15} />打开来源邮件</button>
              <button className="primary" onClick={() => completeTask(selectedTask.id)} disabled={selectedTask.status === '已完成'}><CheckCircle2 size={15} />标记完成</button>
            </footer>
          </aside>
        </div>
      )}
    </div>
  );
}

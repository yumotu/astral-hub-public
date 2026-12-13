import { agentRunState } from '../../shared/agent-runtime.mjs';
import { conversationEntries } from '../../shared/pi-conversation.mjs';
import type { OutboxRow } from './message-outbox';
import type { PiTask } from './pi-tasks';
import type { DelegatedTask } from './SuperAgentCaretaker';
import type { PiTurn } from './types';

// The authorization decision has its own id. Its receipt belongs to the
// original task, just like a stop or a lookup.
export function verifyDelegation(id: string, task?: DelegatedTask | null): DelegatedTask {
  if (
    !id ||
    !task ||
    task.id !== id ||
    !task.status ||
    (task.authorizationRequest && task.authorizationRequest.taskId !== id)
  ) {
    throw new Error('委派回执与原任务不符，请重新核对。');
  }
  return task;
}

// The history endpoint is scoped to one native conversation. The task feed
// spans all conversations; either source can acknowledge a submitted message.
export function paDelivery(
  rows: readonly OutboxRow[],
  conversationId: string | undefined,
  history: readonly { id: string }[],
  tasks: readonly { id: string; conversationId?: string | null }[],
) {
  const observed: string[] = [];
  const pending: OutboxRow[] = [];
  const blocked = new Set<string>();
  if (conversationId) {
    const known = new Set(history.map((turn) => turn.id));
    for (const task of tasks) if (task.conversationId === conversationId) known.add(task.id);
    let uncertain = false;
    for (const row of rows) {
      const { id, conversationId: target } = row.payload;
      if (target !== conversationId) continue;
      if (known.has(id)) {
        observed.push(id);
        continue;
      }
      if (uncertain && row.status === 'queued') blocked.add(id);
      if (row.status === 'unknown') uncertain = true;
      pending.push(row);
    }
  }
  return { observed, pending, blocked };
}

// State is scoped by the signed-in workspace before reaching this selector.
// An accepted submission may arrive before the task feed. The feed supersedes
// its initial receipt, and the server history owns the final text of a turn.
export function conversationState(
  conversationId: string | undefined,
  history: PiTurn[],
  feed: readonly PiTask[],
  rows: readonly OutboxRow[],
) {
  const { observed, pending, blocked } = paDelivery(rows, conversationId, history, feed);
  const snapshots = new Map<string, PiTask>();
  for (const task of feed) {
    if (conversationId && task.conversationId === conversationId) snapshots.set(task.id, task);
  }
  for (const { status, receipt, payload } of pending) {
    const task = receipt?.task;
    if (
      status === 'accepted' &&
      task &&
      task.conversationId === conversationId &&
      task.id === payload.id &&
      !snapshots.has(task.id)
    )
      snapshots.set(task.id, task);
  }
  const tasks = Array.from(snapshots.values());
  const turns = (conversationId ? conversationEntries(history, tasks, conversationId) : []) as {
    turn: PiTurn;
    task: PiTask | null;
  }[];
  const represented = new Set(turns.map(({ turn }) => turn.id));
  const remainingTasks = tasks.filter(({ id }) => !represented.has(id));
  const sendingRows = pending.filter((row) => !snapshots.has(row.payload.id));
  const knownTurns = new Set([
    ...represented,
    ...snapshots.keys(),
    ...sendingRows.map((row) => row.payload.id),
  ]);
  // An already completed turn can race an older, still-running task snapshot.
  // Keep it in the transcript, but never offer to stop the completed work.
  const recorded = new Set(history.map((turn) => turn.id));
  const liveTasks = tasks.filter((task) => !recorded.has(task.id));
  const currentTurn =
    liveTasks.filter((task) => agentRunState(task).busy).at(-1) ?? liveTasks.at(-1);
  return {
    turns,
    remainingTasks,
    currentTurn,
    knownTurns,
    liveTasks,
    observed,
    sendingRows,
    blocked,
  };
}

export type ActivityTarget = 'turn' | 'delegation' | 'receipt';
type Phase = 'attention' | 'working' | 'waiting' | 'past';
export type PaActivity = {
  target: ActivityTarget;
  id: string;
  text: string;
  at: string;
  phase: Phase;
  label: string;
};
type State = Pick<PaActivity, 'phase' | 'label'>;
type ReceiptNote = { id: string; state?: string; createdAt: string; text: string };
const attention = (label: string): State => ({ phase: 'attention', label });
const working = (label: string): State => ({ phase: 'working', label });
const past = (label: string): State => ({ phase: 'past', label });

export function deliveryState(row: OutboxRow, blocked: ReadonlySet<string>): State {
  switch (row.status) {
    case 'held':
      return attention('已暂停，不会自动发送');
    case 'rejected':
      return attention('未能发送');
    case 'queued':
      return blocked.has(row.payload.id)
        ? { phase: 'waiting', label: '等待前一条消息核对送达' }
        : working('排队中');
    case 'sending':
      return working('等待回执');
    // An accepted receipt without a matching task must never claim success.
    default:
      return attention('发送结果待核对');
  }
}

export function turnState(task: PiTask): State {
  const run = agentRunState(task);
  switch (run.state) {
    case 'waiting':
      return attention('等待你的回复');
    case 'unknown':
      return attention('执行结果待核对');
    case 'complete':
      return past('已完成');
    case 'stopped':
      return past('已停止');
    case 'failed':
      return past('执行失败');
    case 'queued':
      return working(task.status === 'queued' ? '排队中' : '等待执行');
    case 'stopping':
      return working('正在停止');
    default:
      return working('正在执行');
  }
}

function delegateState(task: DelegatedTask): State {
  switch (task.status) {
    case 'waiting_user':
      return attention('待你确认');
    case 'queued':
      return working('排队中');
    case 'running':
      return working('正在执行');
    case 'completed':
    case 'succeeded':
    case 'done':
      return past('已完成');
    case 'failed':
    case 'error':
      return past('执行失败');
    case 'cancelled':
    case 'aborted':
    case 'stopped':
      return past('已停止');
    default:
      return attention('执行结果待核对');
  }
}

// Return only actionable pointers and short, user-visible labels. No hidden
// reasoning, authorization details, attachment paths or tool records.
export function activityState(
  conversation: ReturnType<typeof conversationState> | null,
  delegations: readonly DelegatedTask[],
  notes: readonly ReceiptNote[],
) {
  const items: PaActivity[] = [];
  const add = (
    target: ActivityTarget,
    id: string,
    text: string,
    at: string | undefined,
    state: State,
  ) => {
    items.push({ target, id, text: text?.trim() || '附件消息', at: at ?? '', ...state });
  };
  if (conversation) {
    // Persisted turns contain actual replies, not task completion receipts.
    for (const { turn, task } of conversation.turns.slice(-6)) {
      if (!task && turn.output?.trim())
        add('turn', turn.id, turn.input, turn.createdAt, past('已有回复'));
    }
    for (const task of conversation.liveTasks) {
      add('turn', task.id, task.input, task.createdAt, turnState(task));
    }
    for (const row of conversation.sendingRows) {
      add(
        'turn',
        row.payload.id,
        row.payload.input,
        row.createdAt,
        deliveryState(row, conversation.blocked),
      );
    }
  }
  const pending = new Set<string>();
  for (const note of notes) {
    if (note.state !== 'unknown') continue;
    pending.add(note.id);
    add('receipt', note.id, note.text, note.createdAt, attention('委派结果待核对'));
  }
  for (const task of delegations) {
    // The same ID can be present before the user checks a lost response.
    if (!pending.has(task.id))
      add('delegation', task.id, task.title, task.updatedAt || task.createdAt, delegateState(task));
  }
  const rank = { attention: 0, working: 1, waiting: 2, past: 3 };
  items.sort(
    (a, b) => rank[a.phase] - rank[b.phase] || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0),
  );
  const open = items.filter((item) => item.phase !== 'past');
  const recent = items.slice(open.length, open.length + 6);
  const needsAction = open.filter((item) => item.phase === 'attention').length;
  return { open, recent, needsAction, primary: open[0] as PaActivity | undefined };
}

import type { PaRequest, PaTimelineItem } from './PersonalAgentPage';
import type { MailActionPreview } from './MailActions';
import type { AgendaItem } from './SuperAgentAgenda';
import type { FocusRadarSnapshot } from './FocusRadarPage';

export type HubKind = 'agenda' | 'mail' | 'learning' | 'memory' | 'explore';
export type Mail = {
  uid: number;
  subject: string;
  from: string;
  seen: boolean;
  flagged: boolean;
  date: string | null;
};
export type Inbox = { account: string; validity: string | null; messages: Mail[] };
export type MailChange = 'read' | 'move';

// Keep only the target of an action in this tab, never the message or draft.
// A confirmation may outlive its card, the open brief, and even the PA route.
type Receipt = Pick<MailActionPreview, 'id' | 'action' | 'mailbox' | 'destination'> & {
  messages: { uid: number }[];
};
type MailStatus = {
  preview?: Receipt;
  uncertain?: boolean;
  done?: string;
  completedRead?: boolean;
};
type MailEntry = Readonly<MailStatus & { busy?: string }>;
export function mailKey(scope: string, box: Inbox, mail: Mail) {
  return JSON.stringify([
    scope,
    box.account,
    box.validity,
    mail.uid,
    box.validity ? null : mail.date,
  ]);
}

// Avoid storing account identifiers or email addresses in sessionStorage keys.
async function pendingKey(key: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return (
    'astral.pa.pending-mail:' +
    Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
  );
}

export function createMailJournal(storage = () => sessionStorage) {
  let snapshot = new Map<string, MailEntry>();
  const listeners = new Set<() => void>();
  function update(key: string, entry?: MailEntry) {
    snapshot = new Map(snapshot);
    if (entry) snapshot.set(key, entry);
    else snapshot.delete(key);
    for (const notify of listeners) notify();
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    snapshot: (): ReadonlyMap<string, MailEntry> => snapshot,
    reconcileUnread(key: string, before: ReadonlyMap<string, MailEntry>) {
      const previous = before.get(key);
      // Only a new inbox read begun after the confirmed read can supersede it.
      // A pending receipt must survive any number of stale unread responses.
      if (previous?.completedRead && !previous.busy && previous === snapshot.get(key)) update(key);
    },
    async restore(key: string, uid: number) {
      if (snapshot.has(key)) return;
      try {
        const raw = storage().getItem(await pendingKey(key));
        if (!raw || snapshot.has(key)) return;
        const { id, action, destination } = JSON.parse(raw);
        if (
          typeof id !== 'string' ||
          !id ||
          id.length > 128 ||
          !(
            (action === 'read' && destination === null) ||
            (action === 'move' && typeof destination === 'string' && destination)
          )
        )
          return;
        // Never restore permission to write. First ask for the original receipt.
        update(key, {
          uncertain: true,
          preview: { id, action, destination, mailbox: 'INBOX', messages: [{ uid }] },
        });
      } catch {
        // Storage may be disabled. The in-memory journal still protects route changes.
      }
    },
    async run(
      key: string,
      expected: MailEntry | undefined,
      busy: string,
      work: (save: (next?: MailStatus) => void) => Promise<void>,
    ) {
      // A second card may still hold the previous render's confirm handler.
      if (expected?.busy || snapshot.get(key) !== expected) return;
      let status: MailStatus | undefined = expected;
      update(key, { ...status, busy });
      try {
        const slot = await pendingKey(key).catch(() => null);
        await work((next) => {
          if (slot) {
            try {
              if (next?.uncertain && next.preview) {
                const { id, action, destination } = next.preview;
                storage().setItem(slot, JSON.stringify({ id, action, destination }));
              } else storage().removeItem(slot);
            } catch {
              // Blocked storage must not discard the receipt from memory.
            }
          }
          status = next;
          update(key, { ...next, busy });
        });
      } finally {
        update(key, status);
      }
    },
  };
}
export const mailJournal = createMailJournal();

// Only intercept explicit, read-only lookups. Mutations, attachments and ordinary chat
// continue through the existing conversation / delegation paths.
const queries: Record<HubKind, RegExp> = {
  agenda:
    /^(?:(?:今天|今日)(?:的)?(?:日程|安排|待办)|日程|待办)(?:有哪些|有什么|是什么|如何安排)?$|^今天(?:有)?什么安排$|^今天有哪些(?:安排|日程|待办)$/,
  mail: /^(?:(?:未读|重要|高优|最新|最近)(?:的)?)?(?:邮件|收件箱)(?:有哪些|有什么|速览)?$|^有哪些(?:未读|重要)?邮件$/,
  learning:
    /^(?:(?:今天|今日|最近)(?:的)?)?(?:学习|复习)(?:记录|进度|任务|队列|计划|卡片)?$|^今天(?:学|复习)什么$/,
  memory: /^(?:(?:最近|长期)(?:的)?)?(?:记忆|回忆|记录)$|^你(?:还)?记得什么$/,
  explore: /^(?:最近的?)?探索(?:记录|对话|笔记)?$/,
};
export function hubIntent(input: string): HubKind | undefined {
  const query = input
    .trim()
    .replace(/[。！？?!]+$/, '')
    .replace(
      /^(?:请)?(?:帮我|给我)?(?:看看|看一下|查看|查一下|查一查|梳理|回顾|列出|打开|显示)?/,
      '',
    );
  return (Object.keys(queries) as HubKind[]).find((kind) => queries[kind].test(query));
}

export function priority(mail: Mail) {
  if (mail.flagged) return '已加星';
  return /紧急|请尽快|急需|今日截止|今天截止|待确认|等待确认|\burgent\b/i.test(mail.subject)
    ? '主题提醒'
    : '未读';
}
function rank(mail: Mail) {
  return mail.flagged ? 0 : priority(mail) === '主题提醒' ? 1 : 2;
}
async function mailAccount(request: PaRequest, signal?: AbortSignal) {
  const { account } = await request<{ account: { address: string; updatedAt: string } | null }>(
    '/mail/account',
    undefined,
    'GET',
    signal,
  );
  return account ? JSON.stringify([account.address, account.updatedAt]) : '';
}
export async function inbox(
  request: PaRequest,
  signal?: AbortSignal,
  scope?: string,
): Promise<Inbox> {
  const before = mailJournal.snapshot();
  const account = await mailAccount(request, signal);
  if (!account) return { account, validity: null, messages: [] };
  const value = await request<{ messages: Mail[]; uidValidity: string | null }>(
    '/mail/messages?mailbox=INBOX&unread=1&limit=20',
    undefined,
    'GET',
    signal,
  );
  const box = {
    account,
    validity: value.uidValidity,
    messages: value.messages.filter((m) => !m.seen).sort((a, b) => rank(a) - rank(b)),
  };
  signal?.throwIfAborted();
  if (scope)
    await Promise.all(
      box.messages.map((item) => {
        const key = mailKey(scope, box, item);
        mailJournal.reconcileUnread(key, before);
        return mailJournal.restore(key, item.uid);
      }),
    );
  return box;
}
export async function verifyInbox(request: PaRequest, box: Inbox, message: Mail) {
  const fresh = await inbox(request);
  if (
    !fresh.account ||
    fresh.account !== box.account ||
    fresh.validity !== box.validity ||
    !fresh.messages.some(
      (m) =>
        m.uid === message.uid &&
        m.subject === message.subject &&
        m.from === message.from &&
        m.date === message.date,
    )
  )
    throw new Error('邮箱或邮件状态已变化，请刷新速览。');
}
export async function prepareMail(request: PaRequest, message: Mail, action: MailChange) {
  let destination: string | undefined;
  if (action === 'move') {
    const { mailboxes } = await request<{
      mailboxes: { specialUse: string | null; path: string }[];
    }>('/mail/mailboxes');
    const archives = mailboxes.filter(
      (box) => box.specialUse?.toLowerCase() === '\\archive' && box.path !== 'INBOX',
    );
    if (archives.length !== 1) throw new Error('没有唯一的归档文件夹，请到邮件中选择。');
    destination = archives[0].path;
  }
  const preview = await request<MailActionPreview>('/mail/actions/prepare', {
    action,
    mailbox: 'INBOX',
    uids: [message.uid],
    ...(destination ? { destination } : {}),
  });
  const target = preview.messages?.[0];
  if (
    typeof preview.id !== 'string' ||
    !preview.id ||
    preview.state !== 'prepared' ||
    preview.action !== action ||
    preview.mailbox !== 'INBOX' ||
    (destination && preview.destination !== destination) ||
    !Array.isArray(preview.messages) ||
    preview.messages.length !== 1 ||
    !target ||
    target.uid !== message.uid ||
    target.subject !== message.subject.slice(0, 300) ||
    (target.from !== message.from &&
      target.from !== (message.from.match(/<([^<>]*)>$/)?.[1] ?? message.from).slice(0, 254))
  )
    throw new Error('操作预览与这封邮件不一致，请刷新速览。');
  return preview;
}
export async function mailReceipt(request: PaRequest, preview: Receipt, confirm: boolean) {
  const path = '/mail/actions/' + encodeURIComponent(preview.id);
  let result: MailActionPreview;
  try {
    result = confirm
      ? await request<MailActionPreview>(path + '/confirm', { confirm: true })
      : await request<MailActionPreview>(path);
  } catch (error) {
    if (!confirm || (error as Error).name === 'AbortError') throw error;
    // Lost confirmation: query the original receipt, never send the mutation twice.
    result = await request<MailActionPreview>(path);
  }
  if (
    !result ||
    result.id !== preview.id ||
    !['prepared', 'running', 'done', 'unknown', 'denied', 'error'].includes(result.state) ||
    result.action !== preview.action ||
    result.mailbox !== preview.mailbox ||
    result.destination !== preview.destination ||
    !Array.isArray(result.messages) ||
    result.messages.length !== 1 ||
    result.messages[0]?.uid !== preview.messages[0].uid
  )
    throw new Error('邮件回执不匹配。');
  return result;
}

export function localDay(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}
export async function todayAgenda(request: PaRequest, signal?: AbortSignal) {
  const day = localDay();
  const { items } = await request<{ items: AgendaItem[] }>(
    '/superagent/agenda?from=' + day + '&to=' + day,
    undefined,
    'GET',
    signal,
  );
  return items
    .filter((row) => !row.done && (row.date === day || (!row.date && row.kind === 'todo')))
    .sort((a, b) =>
      (a.date ? a.time || '00:00' : '99').localeCompare(b.date ? b.time || '00:00' : '99'),
    );
}
export async function radarUpdates(request: PaRequest, signal: AbortSignal) {
  const { items } = await request<FocusRadarSnapshot>('/focus-radar', undefined, 'GET', signal);
  return items.filter((item) => !item.readAt);
}
export async function lookup(
  request: PaRequest,
  kind: Exclude<HubKind, 'mail'>,
  signal: AbortSignal,
): Promise<PaTimelineItem[]> {
  const get = <T>(path: string) => request<T>(path, undefined, 'GET', signal);
  const card = (id: string, title: string, reason: string, occurredAt: string): PaTimelineItem => ({
    id,
    kind,
    title,
    reason,
    occurredAt,
    sourceRef: { type: kind, id },
    action: { type: `open-${kind}` },
  });
  switch (kind) {
    case 'agenda':
      return (await todayAgenda(request, signal))
        .slice(0, 3)
        .map((a) => card(a.id, a.title, a.date ? a.time || '全天' : '未排期待办', a.updatedAt));
    case 'memory': {
      const { items, sources } = await get<{
        items: PaTimelineItem[];
        sources?: { memory?: string };
      }>('/personal-agent/timeline?kind=memory&limit=3');
      if (sources?.memory === 'unavailable') throw new Error('回忆暂不可用。');
      return items
        .filter((item) => item.sourceRef.type === 'memory' && item.action.type === 'open-memory')
        .slice(0, 3);
    }
    case 'learning': {
      const { lessons } = await get<{
        lessons: { id: string; title: string; createdAt: string; status: string }[];
      }>('/learning/lessons');
      return lessons
        .slice(0, 3)
        .map((l) =>
          card(
            l.id,
            l.title,
            l.status === 'ready' ? '可复习' : l.status === 'generating' ? '生成中' : '未生成',
            l.createdAt,
          ),
        );
    }
    case 'explore': {
      const { conversations } = await get<{
        conversations: { id: string; title: string; updatedAt: string }[];
      }>('/explore');
      return conversations
        .slice(0, 3)
        .map((c) => card(c.id, c.title, '在探索中继续阅读', c.updatedAt));
    }
  }
}

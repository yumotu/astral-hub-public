import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CalendarDays,
  ChevronDown,
  MailOpen,
  Mail as MailIcon,
  PenLine,
  Radar,
} from 'lucide-react';
import type { PaRequest, PaTimelineItem, PersonalAgentPageProps } from './PersonalAgentPage';
import { invalidateAPI } from './resource-cache';
import { serverIdentity } from './session';
import type { Settings } from './types';
import {
  inbox,
  localDay,
  lookup,
  mailJournal,
  mailKey,
  mailReceipt,
  prepareMail,
  priority,
  radarUpdates,
  todayAgenda,
  verifyInbox,
  type Inbox,
  type HubKind,
  type Mail,
  type MailChange,
} from './pa-hub';
import './pa-hub.css';

type HubProps = {
  request: PaRequest;
  settings: Settings;
  owner: string;
  mailResults: ReturnType<typeof mailJournal.snapshot>;
  scope: string;
  onNavigate: PersonalAgentPageProps['onNavigate'];
  open: (item: PaTimelineItem, trigger: HTMLButtonElement) => void;
};
const names = {
  agenda: '日程与待办',
  learning: '学习进度',
  memory: '最近的回忆',
  explore: '最近的探索',
  mail: '邮件速览',
};
const icon = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;
const failure = (e: unknown) => (e instanceof Error ? e.message : '暂时无法读取，请重试。');

async function refreshMailCache(
  { owner, settings }: HubProps,
  uid: number,
  destination: string | null,
) {
  invalidateAPI(settings, '/mail/');
  window.dispatchEvent(new Event('astral:unread-change'));
  const { MailCache } = await import('./mail-cache');
  const cache = new MailCache(JSON.stringify([serverIdentity(settings), owner]));
  try {
    await cache.ready();
    if (destination) {
      cache.invalidateMailbox('INBOX');
      cache.invalidateMailbox(destination);
      cache.invalidateLists();
    } else cache.applySeen('INBOX', [uid], true);
    await cache.flush();
  } finally {
    cache.dispose();
  }
}

function MailPeek({
  hub,
  box,
  item,
  refresh,
}: {
  hub: HubProps;
  box: Inbox;
  item: Mail;
  refresh: () => void;
}) {
  const { request } = hub;
  const [draft, setDraft] = useState('');
  const bubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!draft) return;
    const frame = requestAnimationFrame(() =>
      bubble.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [draft]);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const key = mailKey(hub.scope, box, item);
  const entry = hub.mailResults.get(key);
  const { busy, preview, uncertain, done } = entry ?? {};
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function run(label: string, fn: Parameters<typeof mailJournal.run>[3]) {
    setNotice('');
    try {
      await mailJournal.run(key, entry, label, fn);
    } catch (e) {
      if (live.current) setNotice(failure(e));
    }
  }
  function begin(action: 'draft' | MailChange) {
    void run(action === 'draft' ? '正在拟回复…' : '正在核对邮件…', async (save) => {
      await verifyInbox(request, box, item);
      if (!live.current) return;
      if (action === 'draft') {
        const result = await request<{ draft: string; message?: { uid: number } }>(
          '/mail/messages/' + item.uid + '/draft',
          { mailbox: 'INBOX' },
        );
        if (!result.draft?.trim() || (result.message && result.message.uid !== item.uid))
          throw new Error('未收到对应邮件的草稿。');
        setCopied(false);
        setDraft(result.draft);
      } else {
        const { id, mailbox, destination } = await prepareMail(request, item, action);
        save({ preview: { id, action, mailbox, destination, messages: [{ uid: item.uid }] } });
      }
    });
  }
  function finish() {
    if (!preview) return;
    void run('正在核对结果…', async (save) => {
      save({ preview, uncertain: true });
      const result = await mailReceipt(request, preview, !uncertain);
      if (result.state === 'running' || result.state === 'unknown') return;
      if (result.state === 'prepared') {
        save({ preview });
        setNotice('此操作尚未执行，请重新确认。');
        return;
      }
      if (result.state !== 'done') {
        save();
        throw new Error(result.error || '邮件操作未完成。');
      }
      save({
        completedRead: result.action === 'read',
        done: result.action === 'read' ? '已标记为已读' : '已归档到 ' + result.destination,
      });
      await refreshMailCache(hub, item.uid, result.destination);
    });
  }
  return (
    <>
      <article className="pa-inline pa-hub-card" aria-label="邮件速览" data-kind="mail">
        <small>
          <MailIcon {...icon} />
          {done || priority(item)} · {item.from}
        </small>
        <strong>{item.subject}</strong>
        {preview && !done ? (
          <div className="pa-hub-confirm" role="group" aria-label="确认邮件操作">
            {uncertain
              ? '结果尚未确认，请到邮箱核对，勿重复操作。'
              : preview.action === 'move'
                ? '将这封邮件移至 ' + preview.destination + '？'
                : '将这封邮件标记为已读？'}
            <div className="pa-ideas">
              <button type="button" disabled={!!busy} onClick={finish}>
                {uncertain ? '核对回执' : '确认' + (preview.action === 'read' ? '已读' : '归档')}
              </button>
              {uncertain ? (
                <button type="button" onClick={() => hub.onNavigate?.('mail')}>
                  打开邮件
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    void run('正在取消…', async (save) => {
                      save({ preview, uncertain: true });
                      await request(
                        '/mail/actions/' + encodeURIComponent(preview.id) + '/deny',
                        {},
                      );
                      save();
                    })
                  }
                >
                  取消
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="pa-ideas">
            {!done && (
              <>
                <button type="button" disabled={!!busy} onClick={() => begin('draft')}>
                  <PenLine {...icon} />
                  {draft ? '重新拟回复' : '帮我拟回复'}
                </button>
                <button type="button" disabled={!!busy} onClick={() => begin('read')}>
                  <MailOpen {...icon} />
                  标记已读
                </button>
                <button type="button" disabled={!!busy} onClick={() => begin('move')}>
                  <Archive {...icon} />
                  归档
                </button>
              </>
            )}
            {done && (
              <button type="button" onClick={refresh}>
                刷新速览
              </button>
            )}
            <button type="button" onClick={() => hub.onNavigate?.('mail')}>
              打开邮件
            </button>
          </div>
        )}
        {(busy || notice) && (
          <p role="status">
            {busy || notice}
            {notice && !preview && (
              <button type="button" onClick={refresh}>
                刷新速览
              </button>
            )}
          </p>
        )}
      </article>
      {draft && (
        <div
          ref={bubble}
          className="pa-message pa-hub-draft"
          data-role="assistant"
          aria-label="回复草稿"
          role="status"
        >
          <small>回复草稿 · 未发送</small>
          <p>{draft}</p>
          <div className="pa-ideas">
            <button
              type="button"
              onClick={() =>
                void run('复制中…', async () => {
                  await navigator.clipboard.writeText(draft);
                  setCopied(true);
                })
              }
            >
              {copied ? '已复制' : '复制草稿'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function MailSummary({ box, hub, refresh }: { box: Inbox; hub: HubProps; refresh: () => void }) {
  const [index, setIndex] = useState(0);
  const mail = box.messages[index] ?? box.messages[0];
  if (!mail)
    return (
      <p>
        {box.account ? '收件箱暂无未读邮件。' : '尚未连接邮箱。'}{' '}
        <button type="button" onClick={() => hub.onNavigate?.('mail')}>
          打开邮件
        </button>
      </p>
    );
  return (
    <>
      <MailPeek
        key={mailKey(hub.scope, box, mail)}
        item={mail}
        box={box}
        hub={hub}
        refresh={refresh}
      />
      {box.messages.length > 1 && (
        <div className="pa-ideas">
          <button type="button" onClick={() => setIndex((index + 1) % box.messages.length)}>
            下一封未读
          </button>
        </div>
      )}
    </>
  );
}

type Daily = {
  agenda?: Awaited<ReturnType<typeof todayAgenda>>;
  mail?: Inbox;
  radar?: Awaited<ReturnType<typeof radarUpdates>>;
};

// Reads are scoped to this mounted account. Opening a card never scans the radar,
// marks mail as read, or calls a model.
export function DailyBrief({ hub }: { hub: HubProps }) {
  const [data, setData] = useState<Daily>();
  const [expanded, setExpanded] = useState(false);
  const [revision, reload] = useState(0);
  const refresh = () => reload((x) => x + 1);
  useEffect(() => {
    const ctrl = new AbortController(),
      day = localDay();
    const { request } = hub;
    const load = <K extends 'agenda' | 'mail' | 'radar'>(key: K, promise: Promise<Daily[K]>) => {
      void promise.then(
        (value) => {
          if (!ctrl.signal.aborted) setData((prev) => ({ ...prev, [key]: value }));
        },
        () => {
          if (!ctrl.signal.aborted) setData((prev) => ({ ...prev, [key]: undefined }));
        },
      );
    };
    setData(undefined);
    load('agenda', todayAgenda(request, ctrl.signal));
    load('mail', inbox(request, ctrl.signal, hub.scope));
    load('radar', radarUpdates(request, ctrl.signal));
    const resume = () => {
      if (!document.hidden && localDay() !== day) refresh();
    };
    window.addEventListener('astral:agenda-changed', refresh);
    document.addEventListener('visibilitychange', resume);
    return () => {
      ctrl.abort();
      window.removeEventListener('astral:agenda-changed', refresh);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [revision]);
  if (!data) return null;
  const next = data.agenda?.find((a) => a.date);
  const box = data.mail;
  const first = box?.messages.find(
    (item) => !hub.mailResults.get(mailKey(hub.scope, box, item))?.done,
  );
  const lead = next
    ? '今天' + (next.time ? ' ' + next.time : '') + ' 有「' + next.title + '」。'
    : data.agenda?.length
      ? '有未排期的待办，想先看哪一件？'
      : '我在。一起看看今天的安排吧。';
  const summary = [
    first && (priority(first) === '未读' ? '有未读邮件' : '有一封邮件值得先看'),
    data.radar?.length ? '雷达有 ' + data.radar.length + ' 条动态' : '',
  ]
    .filter(Boolean)
    .join('，');
  return (
    <div className="pa-message pa-hub" data-role="assistant" aria-label="今日简报">
      <p>
        {lead}
        {summary && summary + '。'}
      </p>
      <button
        type="button"
        className="pa-hub-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((x) => !x)}
      >
        {expanded ? '收起今日简报' : '展开今日简报'}
        <ChevronDown {...icon} />
      </button>
      {expanded && (
        <div className="pa-hub-summary">
          <div className="pa-inline pa-hub-card">
            <small>
              <CalendarDays {...icon} />
              日程与待办
            </small>
            {!('agenda' in data)
              ? '正在读取日程…'
              : !data.agenda
                ? '暂时无法读取日程。'
                : !data.agenda.length
                  ? '今天暂无待办或日程。'
                  : data.agenda.slice(0, 3).map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={(e) =>
                          hub.open(
                            {
                              id: a.id,
                              kind: 'agenda',
                              occurredAt: a.updatedAt,
                              title: a.title,
                              reason: a.notes,
                              sourceRef: { type: 'agenda', id: a.id },
                              action: { type: 'open-agenda' },
                            },
                            e.currentTarget,
                          )
                        }
                      >
                        {a.date ? a.time || '全天' : '待排期'} · {a.title}
                      </button>
                    ))}
            <small>
              <Radar {...icon} />
              关注雷达
            </small>
            <button type="button" onClick={() => hub.onNavigate?.('focus-radar')}>
              {!('radar' in data)
                ? '正在读取雷达…'
                : !data.radar
                  ? '雷达暂不可用'
                  : data.radar[0]?.title || '暂无未读动态'}
            </button>
          </div>
          {!('mail' in data) ? (
            <p>正在读取邮件…</p>
          ) : data.mail ? (
            <MailSummary hub={hub} box={data.mail} refresh={refresh} />
          ) : (
            <p>邮件暂不可用。</p>
          )}
          <button className="pa-hub-toggle" type="button" onClick={refresh}>
            刷新简报
          </button>
        </div>
      )}
    </div>
  );
}

export function HubReply({ kind, hub }: { kind: HubKind; hub: HubProps }) {
  const [result, setResult] = useState<Inbox | PaTimelineItem[]>();
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  const refresh = () => reload((x) => x + 1);
  useEffect(() => {
    const ctrl = new AbortController();
    setResult(undefined);
    setError('');
    const read =
      kind === 'mail'
        ? inbox(hub.request, ctrl.signal, hub.scope)
        : lookup(hub.request, kind, ctrl.signal);
    void read.then(
      (value) => {
        if (!ctrl.signal.aborted) setResult(value);
      },
      (e) => {
        if (!ctrl.signal.aborted) setError(failure(e));
      },
    );
    return () => ctrl.abort();
  }, [kind, revision]);
  return (
    <div
      className="pa-message pa-hub"
      data-role="assistant"
      aria-label={names[kind]}
      data-query={kind}
    >
      {error ? (
        <p role="status">
          {error}{' '}
          <button type="button" onClick={refresh}>
            重试查询
          </button>
        </p>
      ) : !result ? (
        <small role="status">正在查看{names[kind]}…</small>
      ) : !Array.isArray(result) ? (
        <MailSummary hub={hub} box={result} refresh={refresh} />
      ) : (
        <article className="pa-inline pa-hub-card" data-kind={kind}>
          <small>{names[kind]}</small>
          {!result.length && <p>暂无相关记录。</p>}
          {result.map((item) => (
            <button type="button" key={item.id} onClick={(e) => hub.open(item, e.currentTarget)}>
              <strong>{item.title}</strong>
              <span>{item.reason}</span>
            </button>
          ))}
        </article>
      )}
    </div>
  );
}

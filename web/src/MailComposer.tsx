import { useBackLayer } from './back-navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Send, Save, Sparkles, LoaderCircle, Square, Check, ChevronDown } from 'lucide-react';
import { api } from './data';
import { usePiTasks, taskPending, taskLabel, type PiTask } from './pi-tasks';
import { PiMarkdown } from './PiMarkdown';
import { useComposerSize, useMailEditorFocus } from './mobile-viewport';
import { lockBodyScroll } from './scroll-lock';
import type { Settings } from './types';
import type { ComposeDraft as Draft, MailDraftSlot, ReplySource } from './mail-compose-draft';
import './mail-composer.css';

type Confirmation = {
  confirmation: string;
  expiresAt: number;
  from: string;
  to: string[];
  subject: string;
  text: string;
};

function matchingTask(task: PiTask | null | undefined, draft: Draft): task is PiTask {
  return !!task && !!draft.taskId && task.id === draft.taskId &&
    task.conversationId === draft.conversationId &&
    (taskPending(task) || ['done', 'cancelled', 'error', 'interrupted'].includes(task.status));
}
type ComposerProps = {
  settings: Settings;
  address: string;
  reply: ReplySource | null;
  slot: MailDraftSlot;
  onClose: () => void;
};

function blankDraft(reply: ReplySource | null): Draft {
  return {
    id: crypto.randomUUID(),
    to: reply?.to || '',
    subject: reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : '',
    text: '',
    conversationId: crypto.randomUUID(),
  };
}

export function MailComposer(props: ComposerProps) {
  const [loaded, setLoaded] = useState<{ slot: MailDraftSlot; saved?: Draft }>();
  const { slot, onClose } = props;
  useEffect(() => {
    let live = true;
    void slot.read().then((saved) => {
      if (live) setLoaded({ slot, saved });
    });
    return () => {
      live = false;
    };
  }, [slot]);
  useBackLayer(loaded?.slot !== slot, onClose, 100);
  if (loaded?.slot !== slot)
    return (
      <div className="mail-compose-overlay">
        <button
          type="button"
          className="secondary"
          autoFocus
          onClick={onClose}
          onKeyDown={(e) => {
            if (e.key === 'Tab') e.preventDefault();
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) onClose();
          }}
        >
          正在读取本机草稿 · 取消
        </button>
      </div>
    );
  return <Editor {...props} saved={loaded.saved} />;
}

function Editor({
  settings,
  address,
  reply,
  slot,
  onClose,
  saved,
}: ComposerProps & { saved?: Draft }) {
  const [draft, setDraft] = useState<Draft>(() => {
    if (!saved || (reply && saved.to !== reply.to)) return blankDraft(reply);
    return { ...saved, to: reply?.to ?? saved.to };
  });
  const [temporary, setTemporary] = useState(slot.temporary);
  const mounted = useRef(false);
  const dirty = useRef(false);
  const pending = useRef<Promise<void> | undefined>(undefined);
  async function close() {
    const saving = pending.current;
    await saving;
    if (mounted.current && saving === pending.current) onClose();
  }
  const [instruction, setInstruction] = useState(draft.instruction || ''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(''),
    [confirmation, setConfirmation] = useState<Confirmation | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [localTask, setLocalTask] = useState<PiTask | null>(null),
    [sent, setSent] = useState(false),
    [previousText, setPreviousText] = useState<string | null>(null),
    [sendUnknown, setSendUnknown] = useState(!!draft.sendUnknown),
    [agentOpen, setAgentOpen] = useState(true);
  const { tasks, connection, failure, reconnect } = usePiTasks(settings, true);
  const task = tasks.find((t) => matchingTask(t, draft)) ||
    (matchingTask(localTask, draft) ? localTask : null);
  const unresolved = !!draft.pendingAssist && !task;
  const active = !!task && taskPending(task),
    valid = !!draft.to.trim() && !!draft.subject.trim() && !!draft.text.trim();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null),
    body = useRef<HTMLTextAreaElement>(null),
    agentInput = useRef<HTMLTextAreaElement>(null);
  useComposerSize(body, draft.text, { min: 120, max: 440, ratio: 0.42 });
  useComposerSize(agentInput, instruction, { min: 68 });
  useMailEditorFocus(panel);
  useEffect(() => {
    if (!task || taskPending(task) || !draft.pendingAssist || sent || sendUnknown) return;
    dirty.current = true;
    setDraft(current => current.taskId === task.id ? { ...current, pendingAssist: undefined } : current);
  }, [task, draft.pendingAssist, sent, sendUnknown]);
  useBackLayer(
    true,
    () => {
      if (busy) return;
      if (confirmation) setConfirmation(null);
      else void close();
    },
    100,
  );
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = panel.current?.querySelector<HTMLElement>('[role="alertdialog"]');
    const destination =
      dialog ??
      (innerWidth <= 800 || sent || sendUnknown
        ? panel.current
        : reply
          ? body.current
          : input.current);
    destination?.focus({ preventScroll: true });
  }, [confirmation, draft.id, sent, sendUnknown, reply]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !busy) {
        e.preventDefault();
        if (confirmation) setConfirmation(null);
        else void close();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [busy, confirmation, onClose]);
  useEffect(() => {
    if (!dirty.current || sent || sendUnknown) return;
    pending.current = slot.save({ ...draft, instruction }).then(() => {
      if (mounted.current && slot.temporary) setTemporary(true);
    });
  }, [slot, draft, instruction, sent, sendUnknown]);
  function changeInstruction(value: string) {
    dirty.current = true;
    setInstruction(value);
  }
  useEffect(() => lockBodyScroll(), []);
  const update = (field: 'to' | 'subject' | 'text', value: string) => {
    dirty.current = true;
    setDraft((d) => ({ ...d, [field]: value }));
    setConfirmation(null);
    setConfirmed(false);
    setNotice('');
  };
  const fields = () => ({
    id: draft.id,
    to: draft.to
      .split(/[,;，；]/)
      .map((x) => x.trim())
      .filter(Boolean),
    subject: draft.subject,
    text: draft.text,
    ...(reply ? { reply: { uid: reply.uid, mailbox: reply.mailbox } } : {}),
  });
  async function save() {
    setBusy('save');
    setError('');
    try {
      const result = await api<{ draftMailbox: string; warning?: string }>(
        settings,
        '/mail/compose/draft',
        fields(),
      );
      setNotice(result.warning || `已保存到邮箱草稿 · ${result.draftMailbox}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  async function prepare() {
    setBusy('prepare');
    setError('');
    setConfirmed(false);
    try {
      const payload = fields();
      const result = await api<Confirmation>(settings, '/mail/compose/prepare', payload);
      if (
        !result.confirmation ||
        !Number.isFinite(result.expiresAt) ||
        result.from !== address ||
        result.subject !== payload.subject.trim() ||
        result.text !== payload.text.trim() ||
        JSON.stringify(result.to) !== JSON.stringify(payload.to)
      )
        throw new Error('发件人或邮件内容已变化，请返回核对。');
      setConfirmation(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function expirePreview() {
    setConfirmation(null);
    setConfirmed(false);
    setError('发送确认已过期，邮件未发送。请重新检查内容。');
  }
  useEffect(() => {
    if (!confirmation || busy) return;
    const timer = setTimeout(expirePreview, Math.max(0, confirmation.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [confirmation, busy]);
  async function send() {
    if (!confirmation || !confirmed || busy || sendUnknown) return;
    if (confirmation.expiresAt <= Date.now()) return expirePreview();
    setBusy('send');
    setError('');
    const restoreExpired = () => {
      pending.current = slot.save({ ...draft, instruction, sendUnknown: false });
      expirePreview();
    };
    try {
      // Only this explicit confirmation can send. A lost receipt must reopen as unknown.
      await slot.save({ ...draft, instruction, sendUnknown: true });
      if (confirmation.expiresAt <= Date.now()) return restoreExpired();
      if (!mounted.current) return;
      const receipt = await api<{ ok: boolean }>(settings, '/mail/compose/send', {
        confirmation: confirmation.confirmation,
        confirm: true,
      });
      if (receipt?.ok !== true) throw new Error('未收到明确的发送回执。');
      pending.current = slot.clearSent(draft.id);
      setSent(true);
      setNotice('邮件已发送');
      setConfirmation(null);
    } catch (e) {
      const failure = e as { status?: number; code?: string };
      // A generic 409 may mean the send was already claimed.
      if (failure.status === 409 && failure.code === 'MAIL_CONFIRMATION_EXPIRED')
        return restoreExpired();
      setConfirmation(null);
      setError((e as Error).message);
      setSendUnknown(true);
    } finally {
      setBusy('');
    }
  }
  async function assist() {
    if (busy || sent || sendUnknown || active || (!unresolved && !instruction.trim())) return;
    setBusy('agent');
    setError('');
    const id = unresolved ? draft.taskId! : crypto.randomUUID();
    const original = unresolved ? draft.pendingAssist! : {
      instruction, to: draft.to, subject: draft.subject, text: draft.text,
    };
    const next = { ...draft, instruction, taskId: id, pendingAssist: original };
    dirty.current = false;
    setLocalTask(null);
    setDraft(next);
    try {
      // A lost acknowledgement must survive closing the editor. Never substitute
      // newer text when explicitly retrying the previous operation.
      pending.current = slot.save(next);
      await pending.current;
      if (!mounted.current) return;
      setTemporary(slot.temporary);
      const r = await api<{ task: PiTask }>(settings, '/mail/compose/assist', {
        id,
        conversationId: draft.conversationId,
        ...original,
        ...(reply ? { reply: { uid: reply.uid, mailbox: reply.mailbox } } : {}),
      });
      if (!matchingTask(r.task, next)) throw new Error('起草回执不匹配，请核对原任务。');
      setLocalTask(r.task);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="mail-compose-overlay">
      <section
        ref={panel}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const root =
            event.currentTarget.querySelector('[role="alertdialog"]') ?? event.currentTarget;
          const focusable = [
            ...root.querySelectorAll<HTMLElement>(
              'button:enabled, input:enabled, textarea:enabled, summary, a[href]',
            ),
          ].filter((element) => element.getClientRects().length);
          const first = focusable[0],
            last = focusable.at(-1);
          if (
            !root.contains(document.activeElement) ||
            (event.shiftKey
              ? document.activeElement === first || document.activeElement === root
              : document.activeElement === last)
          ) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
        className="mail-composer"
        role="dialog"
        aria-modal="true"
        aria-label={reply ? '撰写回复' : '编写邮件'}
      >
        <header>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <h2>{reply ? '撰写回复' : '编写邮件'}</h2>
            <small>
              {address} · {sent ? '已发送' : temporary ? '草稿仅本页保留' : '本机草稿'}
            </small>
          </div>
          <button
            className="icon-btn"
            aria-label="关闭写信窗口"
            disabled={busy === 'send'}
            onClick={close}
          >
            <X size={20} />
          </button>
        </header>
        <div className="mail-compose-content">
          <div className="mail-compose-edit">
            <label>
              收件人
              <input
                ref={input}
                value={draft.to}
                onChange={(e) => update('to', e.target.value)}
                readOnly={!!reply || sent || !!busy || sendUnknown}
                maxLength={2600}
                placeholder="name@example.com；多个地址用分号分隔"
                autoComplete="off"
              />
            </label>
            <label>
              主题
              <input
                value={draft.subject}
                onChange={(e) => update('subject', e.target.value)}
                maxLength={300}
                readOnly={sent || !!busy || sendUnknown}
                autoComplete="off"
                placeholder="邮件主题"
              />
            </label>
            <textarea
              ref={body}
              className="mail-compose-body"
              aria-label="邮件正文"
              autoComplete="off"
              placeholder="在这里写下你的邮件，也可以让右侧助手先起草…"
              value={draft.text}
              onChange={(e) => update('text', e.target.value)}
              maxLength={20000}
              readOnly={sent || !!busy || sendUnknown}
            />
            {reply && (
              <details className="mail-compose-original">
                <summary>查看原邮件</summary>
                <pre>{reply.text}</pre>
              </details>
            )}
            <small className="mail-compose-count">
              {draft.text.length.toLocaleString()} / 20,000 字
            </small>
          </div>
          <aside className={`mail-compose-agent ${agentOpen ? 'expanded' : ''}`}>
            <button
              className="mail-compose-agent-heading"
              aria-expanded={agentOpen}
              onClick={() => setAgentOpen(!agentOpen)}
            >
              <Sparkles size={16} />
              <strong>Pi 撰写助手</strong>
              <ChevronDown size={14} />
            </button>
            <div className="mail-compose-agent-content">
              <p className="field-help">
                描述意图、语气或修改要求。助手只起草正文；你选择采用后再保存或发送。
              </p>
              <div className="mail-compose-presets">
                {['简洁、礼貌地起草', '润色当前正文，保持原意', '检查语气、事实和遗漏'].map((x) => (
                  <button
                    key={x}
                    disabled={active || sent || sendUnknown || !!busy}
                    onClick={() => changeInstruction(x)}
                  >
                    {x}
                  </button>
                ))}
              </div>
              <textarea
                ref={agentInput}
                aria-label="给邮件助手的要求"
                autoComplete="off"
                rows={3}
                placeholder="例如：回复已收到，周五前提供资料，语气自然简洁。"
                maxLength={1800}
                value={instruction}
                onChange={(e) => changeInstruction(e.target.value)}
                disabled={sent || sendUnknown || !!busy}
              />
              <div className="action-row">
                {active ? (
                  <button
                    className="secondary"
                    onClick={() =>
                      void api(settings, `/pi/tasks/${task!.id}`, undefined, 'DELETE').catch((e) =>
                        setError(e.message),
                      )
                    }
                  >
                    <Square size={13} />
                    停止起草
                  </button>
                ) : (
                  <button
                    className="secondary"
                    disabled={!!busy || (!unresolved && !instruction.trim()) || sent || sendUnknown}
                    onClick={() => void assist()}
                  >
                    {busy === 'agent' ? (
                      <LoaderCircle className="spin" size={14} />
                    ) : (
                      <Sparkles size={14} />
                    )}
                    {unresolved ? '按原内容重试' : '让 Agent 协助'}
                  </button>
                )}
              </div>
              {unresolved && (
                <div className="field-help" role="status">
                  起草结果待核对。重试沿用原编号和原文，保留你后来的编辑。
                  <button className="text-link" type="button" disabled={!!busy || sent || sendUnknown}
                    onClick={() => {
                      dirty.current = true;
                      setDraft(d => ({ ...d, taskId: undefined, pendingAssist: undefined }));
                      setError('');
                    }}>已核对，结束等待</button>
                </div>
              )}
              {connection !== 'connected' && draft.taskId && (
                <p className="field-help">
                  {failure || '正在重新连接任务状态…'}{' '}
                  <button className="text-link" onClick={reconnect}>
                    重新连接
                  </button>
                </p>
              )}
              {task && (
                <div className="mail-compose-suggestion">
                  <div className="mail-agent-status">
                    {active ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />}{' '}
                    {taskLabel(task)}
                    {active && task.phase ? ` · ${task.phase}` : ''}
                  </div>
                  {task.output && <PiMarkdown text={task.output} />}
                  {task.error && <p className="error">{task.error}</p>}
                  {task.status === 'done' && !!task.output && (
                    <button
                      className="secondary"
                      disabled={sent || sendUnknown || !!busy}
                      onClick={() => {
                        setPreviousText(draft.text);
                        update('text', task.output);
                        setNotice('已采用助手建议，请检查正文。');
                      }}
                    >
                      采用此正文
                    </button>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="mail-compose-notice" role="status">
            {notice}
          </p>
        )}
        {previousText !== null && !sent && !sendUnknown && !busy && (
          <div className="mail-compose-undo">
            <span>已替换正文</span>
            <button
              className="text-link"
              onClick={() => {
                update('text', previousText);
                setPreviousText(null);
                setNotice('已恢复替换前的正文。');
              }}
            >
              撤销替换
            </button>
          </div>
        )}
        <footer>
          <span>
            {sendUnknown
              ? '发送结果待核对，请先查看已发送邮件。'
              : (reply ? '回复原发件人' : '新邮件') + ' · 发送需再次确认'}
          </span>
          {sent ? (
            <button className="primary" onClick={close}>
              完成
            </button>
          ) : sendUnknown ? (
            <button
              className="secondary"
              onClick={() => {
                dirty.current = false;
                setDraft(blankDraft(reply));
                setInstruction('');
                setLocalTask(null);
                setPreviousText(null);
                setNotice('');
                setError('');
                setSendUnknown(false);
                setConfirmed(false);
                pending.current = slot.save(undefined);
              }}
            >
              已核对，清空并另写
            </button>
          ) : (
            <>
              <button className="secondary" disabled={!valid || !!busy} onClick={() => void save()}>
                {busy === 'save' ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                保存到邮箱草稿
              </button>
              <button
                className="primary"
                disabled={!valid || !!busy || sendUnknown}
                onClick={() => void prepare()}
              >
                <Send size={14} />
                检查并发送
              </button>
            </>
          )}
        </footer>
        {confirmation && (
          <div
            className="mail-compose-confirm"
            role="alertdialog"
            tabIndex={-1}
            aria-modal="true"
            aria-label="确认发送邮件"
          >
            <div>
              <header>
                <h3>确认发送</h3>
                <button
                  className="icon-btn"
                  aria-label="返回编辑"
                  disabled={busy === 'send'}
                  onClick={() => setConfirmation(null)}
                >
                  <X size={18} />
                </button>
              </header>
              <dl>
                <dt>发件人</dt>
                <dd>{confirmation.from}</dd>
                <dt>收件人</dt>
                <dd>{confirmation.to.join('；')}</dd>
                <dt>主题</dt>
                <dd>{confirmation.subject}</dd>
              </dl>
              <pre>{confirmation.text}</pre>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                我已检查收件人、主题与正文
              </label>
              <div className="action-row">
                <button
                  className="secondary"
                  disabled={busy === 'send'}
                  onClick={() => setConfirmation(null)}
                >
                  返回编辑
                </button>
                <button
                  className="primary"
                  disabled={
                    !confirmed || !!busy || sendUnknown
                  }
                  onClick={() => void send()}
                >
                  {busy === 'send' && <LoaderCircle size={14} className="spin" />}确认发送
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

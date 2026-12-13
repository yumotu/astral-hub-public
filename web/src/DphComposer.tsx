import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Paperclip, Plus, Slash, Square, TerminalSquare, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { AvailabilityButton } from './AvailabilityButton';
import { VoiceInput } from './VoiceInput';
import type { dphEffort } from './dph-effort';
import './dph-composer.css';

export function DphSheet({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useBackLayer(true, close, 82);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="dph-sheet"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="dph-sheet-body">
        <header>
          <strong>{title}</strong>
          <button type="button" aria-label={'关闭' + title} onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="dph-sheet-scroll">{children}</div>
      </div>
    </dialog>,
    document.body,
  );
}

type Effort = ReturnType<typeof dphEffort>;
type EffortProps = { effort: Effort; status?: string; setEffort: (id: string) => void };

export function DphEffortPicker({ effort, status, setEffort }: EffortProps) {
  const usable = !status && effort.options.length > 0;
  if (!effort.options.length && !effort.problem && !status)
    return <p className="dph-effort-info">思考强度 · 主机未提供可调档位</p>;
  return (
    <label className="dph-effort">
      <span>思考强度</span>
      <select
        aria-label="思考强度"
        disabled={!usable}
        value={effort.current?.id ?? ''}
        onChange={(e) => {
          const id = e.currentTarget.value;
          if (usable && id !== effort.value && effort.options.some((o) => o.id === id))
            setEffort(id);
        }}
      >
        {!effort.current && (
          <option value="" disabled>
            {effort.problem ? '原选项不可用' : effort.label}
          </option>
        )}
        {effort.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {status && <small role="status">{status}</small>}
      {!status && effort.current?.description && <small>{effort.current.description}</small>}
    </label>
  );
}

export function DphComposerActions({
  scope,
  effort,
  status,
  setEffort,
  attach,
  skills,
  terminal,
  insertVoice,
  hasContent,
  working,
  stop,
  runKey,
  stopPending,
  sendLabel,
  blocked,
  refresh,
  error,
}: EffortProps & {
  scope: string;
  attach?: () => void;
  skills?: () => void;
  terminal?: () => void;
  insertVoice: (text: string) => void;
  hasContent: boolean;
  working: boolean;
  stop: () => void;
  runKey: string;
  stopPending: boolean;
  sendLabel: string;
  blocked?: string;
  refresh?: () => void;
  error?: string;
}) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState<string>();
  const [help, setHelp] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const more = !!(skills || terminal || effort.options.length);
  const problem = error || effort.problem;
  const available = more || !!attach || !!problem;
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const choose = (action: () => void) => {
    close();
    action();
  };
  const sendReason = blocked || problem;
  return (
    <>
      {problem && (
        <div className="dph-attention" role="alert">
          <span>{problem}</span>
          {refresh && (error || !effort.options.length) ? (
            <button type="button" onClick={refresh}>
              刷新核对
            </button>
          ) : (
            <button type="button" onClick={() => setOpen(true)}>
              重新选择
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className="dph-add"
        ref={trigger}
        aria-label={more || problem ? '添加与工具' : '添加附件'}
        aria-haspopup={more || problem ? 'dialog' : undefined}
        aria-expanded={more || problem ? open : undefined}
        disabled={!available}
        onClick={() => {
          if (more || problem) setOpen(true);
          else attach?.();
        }}
      >
        {more || problem ? <Plus size={19} /> : <Paperclip size={19} />}
      </button>
      <div className="dph-send">
        <VoiceInput key={scope} scope={scope} insert={insertVoice} />
        {working && (
          <button
            type="button"
            className="dph-stop"
            aria-label="停止当前任务"
            disabled={stopPending}
            onClick={() => setStopping(runKey)}
          >
            <Square size={15} />
          </button>
        )}
        {hasContent && (
          <AvailabilityButton
            type="submit"
            className="primary composer-primary-action"
            aria-label="发送给DSH"
            reason={sendReason}
            explain={setHelp}
          >
            {working ? <span>{sendLabel}</span> : <ArrowUp size={18} />}
          </AvailabilityButton>
        )}
      </div>
      {help && help === sendReason && !problem && (
        <p role="status" className="dph-attention">
          <span>{help}</span>
          <button type="button" onClick={() => setHelp('')}>
            收起
          </button>
        </p>
      )}
      {stopping !== undefined && (
        <DphSheet title="停止当前任务" close={() => setStopping(undefined)}>
          {working && stopping === runKey && !stopPending ? (
            <>
              <p>已执行的操作不会撤销，输入框中的草稿会保留。</p>
              <button type="button" onClick={() => setStopping(undefined)}>
                继续运行
              </button>
              <button
                type="button"
                onClick={() => {
                  setStopping(undefined);
                  stop();
                }}
              >
                确认停止
              </button>
            </>
          ) : (
            <p role="status">任务状态已变化，请关闭并核对最新进度。</p>
          )}
        </DphSheet>
      )}
      {open && (
        <DphSheet title="添加与工具" close={close}>
          {attach && (
            <button type="button" onClick={() => choose(attach)}>
              <Paperclip size={18} />
              添加附件
            </button>
          )}
          {skills && (
            <button type="button" onClick={() => choose(skills)}>
              <Slash size={17} />
              技能
            </button>
          )}
          {terminal && (
            <button type="button" onClick={() => choose(terminal)}>
              <TerminalSquare size={17} />
              终端
            </button>
          )}
          <DphEffortPicker effort={effort} status={status} setEffort={setEffort} />
          {problem && <p role="alert">{problem}</p>}
          {refresh && problem && (
            <button type="button" onClick={refresh}>
              刷新核对
            </button>
          )}
        </DphSheet>
      )}
    </>
  );
}

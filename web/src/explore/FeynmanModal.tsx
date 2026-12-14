/** @deprecated 探索页暂未挂载费曼复述界面。保留弹窗实现，供恢复入口时使用。 */
import { Check, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useBackLayer } from '../back-navigation';

type Highlight = {
  id: string;
  conversationId: string;
  messageId: string | null;
  quote: string;
  status: 'pending' | 'digested';
  createdAt: string;
};

type Verification = {
  passed: boolean;
  feedback: string;
  highlight: Highlight;
  node: { id: string; highlightId: string; label: string; explanation: string; createdAt: string } | null;
};

export type FeynmanModalProps = {
  highlight: Highlight;
  verify: (explanation: string, signal?: AbortSignal) => Promise<Verification>;
  onVerified: (result: Verification) => void;
  onClose: () => void;
};

const EXPLANATION_LIMIT = 8_000;

export default function FeynmanModal(props: FeynmanModalProps) {
  return <FeynmanDialog key={props.highlight.id} {...props} />;
}

function FeynmanDialog({ highlight, verify, onVerified, onClose }: FeynmanModalProps) {
  const titleId = useId();
  const editorId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const pressedBackdrop = useRef(false);
  const [explanation, setExplanation] = useState('');
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [passed, setPassed] = useState(false);
  const length = explanation.length;
  const canSubmit = !pending && !!explanation.trim() && length <= EXPLANATION_LIMIT;

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    editor.current?.focus({ preventScroll: true });
    return () => {
      const controller = request.current;
      request.current = null;
      controller?.abort();
      node.close();
    };
  }, []);

  function stop() {
    const controller = request.current;
    request.current = null;
    controller?.abort();
    setPending(false);
  }

  function close() {
    stop();
    dialog.current?.close();
    onClose();
  }

  useBackLayer(true, close, 110);

  function isBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return false;
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left || event.clientX >= box.right
      || event.clientY < box.top || event.clientY >= box.bottom;
  }

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape') event.stopPropagation();
    if (event.key !== 'Tab') return;
    const first = closeButton.current;
    const last = actionButton.current;
    if (event.shiftKey && document.activeElement === first && last) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last && first) {
      event.preventDefault();
      first.focus();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || request.current || passed) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFeedback('');
    setError('');
    let result: Verification;
    try {
      result = await verify(explanation, controller.signal);
    } catch {
      if (request.current !== controller) return;
      request.current = null;
      setPending(false);
      setError('暂时无法完成校验。复述内容仍在，可以重新提交。');
      return;
    }
    if (request.current !== controller) return;
    request.current = null;
    setPending(false);
    setPassed(result.passed);
    setFeedback(result.feedback);
    onVerified(result);
  }

  return (
    <dialog
      ref={dialog}
      className="explore-feynman-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onKeyDown={handleKey}
      onPointerDown={(event) => { pressedBackdrop.current = isBackdrop(event); }}
      onClick={(event) => {
        if (pressedBackdrop.current && isBackdrop(event)) close();
        pressedBackdrop.current = false;
      }}
    >
      <style>{styles}</style>
      <form onSubmit={(event) => void submit(event)}>
        <div className="explore-feynman-heading">
          <h2 id={titleId}>费曼复述</h2>
          <button ref={closeButton} type="button" className="explore-feynman-close" aria-label="关闭费曼复述" onClick={close}>
            <X size={19} aria-hidden="true" />
          </button>
        </div>
        <blockquote className="explore-feynman-quote">{highlight.quote}</blockquote>
        <label htmlFor={editorId}>用自己的话解释这个概念</label>
        <textarea
          ref={editor}
          id={editorId}
          value={explanation}
          rows={4}
          readOnly={pending || passed}
          aria-invalid={length > EXPLANATION_LIMIT || undefined}
          aria-describedby={length > EXPLANATION_LIMIT ? editorId + '-limit' : undefined}
          onChange={(event) => setExplanation(event.target.value)}
        />
        {length > EXPLANATION_LIMIT && (
          <p id={editorId + '-limit'} role="alert">复述最多 8,000 字符，当前 {length.toLocaleString()} 字符。</p>
        )}
        <div className="explore-feynman-feedback" data-passed={passed || undefined} role="status" aria-live="polite">
          {pending ? '正在校验你的复述…' : passed ? (
            <><Check size={18} aria-hidden="true" /><div><strong>已点亮知识锚点</strong>{feedback && <p>{feedback}</p>}</div></>
          ) : feedback}
        </div>
        {error && <p className="explore-feynman-error" role="alert">{error}</p>}
        <div className="explore-feynman-actions">
          {!passed && (
            <button type="button" onClick={pending ? stop : close}>{pending ? '取消校验' : '稍后再说'}</button>
          )}
          <button
            ref={actionButton}
            type={passed ? 'button' : 'submit'}
            className="explore-feynman-primary"
            aria-disabled={(!passed && !canSubmit) || undefined}
            onClick={passed ? close : undefined}
          >
            {passed ? '完成' : '提交校验'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const styles = `
  .explore-feynman-dialog {
    position: fixed;
    --explore-dialog-top: var(--app-viewport-top, 0px);
    --explore-dialog-height: var(--app-viewport-height, 100dvh);
    inset: calc(var(--explore-dialog-top) + 12px) 0
      max(12px, calc(100dvh - var(--explore-dialog-top) - var(--explore-dialog-height) + 12px));
    width: min(540px, calc(100% - 24px));
    max-width: none;
    max-height: calc(var(--explore-dialog-height) - 24px - env(safe-area-inset-bottom));
    margin: auto;
    padding: 0;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 20px;
    box-shadow: var(--shadow-lg);
    overflow: auto;
    overscroll-behavior: contain;
  }
  .explore-feynman-dialog::backdrop { background: rgba(17, 16, 30, .58); }
  .explore-feynman-dialog form { display: grid; gap: 12px; padding: clamp(14px, 4vw, 24px); }
  .explore-feynman-heading, .explore-feynman-actions { display: flex; align-items: center; gap: 8px; }
  .explore-feynman-heading { justify-content: space-between; }
  .explore-feynman-heading h2 { margin: 0; font-size: 20px; }
  .explore-feynman-quote {
    max-height: 112px;
    margin: 0;
    padding: 10px 12px;
    overflow: auto;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    border-inline-start: 2px solid var(--accent);
    border-radius: 6px 10px 10px 6px;
    background: var(--surface-raised, var(--surface-2));
  }
  .explore-feynman-dialog label { font-weight: 600; }
  .explore-feynman-dialog textarea {
    width: 100%;
    min-height: 96px;
    max-height: 32dvh;
    padding: 10px 12px;
    resize: vertical;
    font: inherit;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface-content, var(--surface));
    color: var(--text);
  }
  .explore-feynman-dialog button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    color: var(--text);
    background: var(--surface-content, var(--surface));
  }
  .explore-feynman-dialog .explore-feynman-close { min-width: 44px; padding: 0; }
  .explore-feynman-actions { flex-wrap: wrap; justify-content: flex-end; }
  .explore-feynman-dialog .explore-feynman-primary {
    color: var(--on-accent);
    background: var(--accent);
    border-color: transparent;
    font-weight: 600;
  }
  .explore-feynman-dialog button[aria-disabled="true"] { opacity: .56; cursor: default; }
  .explore-feynman-dialog :is(button, textarea):focus-visible {
    outline: 2px solid var(--focus-ring, var(--accent));
    outline-offset: 2px;
  }
  .explore-feynman-feedback:not(:empty), .explore-feynman-error {
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--surface-raised, var(--surface-2));
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .explore-feynman-feedback:empty { margin-top: -12px; }
  .explore-feynman-feedback[data-passed] { display: flex; align-items: flex-start; gap: 8px; }
  .explore-feynman-feedback > svg { flex: none; }
  .explore-feynman-dialog p { margin: 0; }
`;

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Search, X } from 'lucide-react';
import { useBackLayer } from '../back-navigation';
import { matchingChoices, pickerBounds, type Choice } from './choice-search';
import './choice-search.css';

type Props = {
  label: string;
  value: string;
  options: readonly Choice[];
  disabled?: boolean;
  onChoose: (value: string) => void;
};

// Companion to the native select. Opening or filtering never changes its value.
export function ChoiceSearch({ label, value, options, disabled, onChoose }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = open ? matchingChoices(options, query) : [];
  const name = '查找' + label;
  function close() {
    dialog.current?.close();
    setOpen(false);
    setQuery('');
    // A live directory can go empty while the picker is open.
    const button = trigger.current;
    const target = button?.disabled
      ? button
          .closest('[role="group"]')
          ?.querySelector<HTMLElement>('select:enabled,button:enabled')
      : button;
    target?.focus({ preventScroll: true });
  }
  function back() {
    if (!query) return close();
    setQuery('');
    input.current?.focus({ preventScroll: true });
  }
  useBackLayer(open, back, 125);
  useLayoutEffect(() => {
    const panel = dialog.current;
    const button = trigger.current;
    if (!open || !panel || !button) return;
    const view = window.visualViewport;
    function place() {
      if (!panel || !button) return;
      const { side, top, left, width, height } = pickerBounds(
        {
          top: view?.offsetTop ?? 0,
          left: view?.offsetLeft ?? 0,
          width: view?.width ?? window.innerWidth,
          height: view?.height ?? window.innerHeight,
        },
        button.getBoundingClientRect(),
        matchMedia('(pointer:coarse)').matches,
      );
      panel.dataset.side = side;
      Object.assign(panel.style, {
        top: top + 'px',
        left: left + 'px',
        width: width + 'px',
        height: height + 'px',
      });
    }
    place();
    panel.showModal();
    input.current?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
      panel.close();
    };
  }, [open]);
  useLayoutEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [query]);
  function choose(choice: Choice) {
    if (disabled || !options.some((item) => item.value === choice.value && !item.disabled)) return;
    close();
    onChoose(choice.value);
  }
  function keydown(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      back();
      return;
    }
    const field = event.target === input.current;
    const buttons = Array.from(
      results.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [],
    );
    if (field && key === 'Enter') {
      event.preventDefault();
      // A query with multiple matches requires an explicit selection.
      if (buttons.length === 1) buttons[0].click();
      else buttons[0]?.focus();
      return;
    }
    if (
      !buttons.length ||
      (!['ArrowDown', 'ArrowUp'].includes(key) && (field || !['Home', 'End'].includes(key)))
    )
      return;
    event.preventDefault();
    const i = buttons.indexOf(event.target as HTMLButtonElement);
    const last = buttons.length - 1;
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? last
          : key === 'ArrowDown'
            ? Math.min(i + 1, last)
            : i === -1
              ? last
              : i - 1;
    (next < 0 ? input.current : buttons[next])?.focus();
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="choice-search-trigger"
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled || !options.length}
        onClick={() => setOpen(true)}
      >
        <Search size={17} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="choice-search"
          id={id}
          aria-label={name}
          onKeyDown={keydown}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            back();
          }}
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;
            const r = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < r.left ||
              event.clientX > r.right ||
              event.clientY < r.top ||
              event.clientY > r.bottom
            )
              close();
          }}
        >
          <header>
            <h2>{name}</h2>
            <button type="button" onClick={close} aria-label="关闭查找">
              <X size={18} strokeWidth={1.75} aria-hidden />
            </button>
          </header>
          <div className="choice-query">
            <Search size={16} strokeWidth={1.75} aria-hidden />
            <input
              ref={input}
              type="search"
              placeholder="输入名称或编号"
              aria-label="按名称或编号查找"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <span role="status">{matches.length} 项</span>
          </div>
          <div ref={results} className="choice-list">
            {!matches.length && (
              <p>{options.length ? '没有匹配项，请检查名称或编号。' : '当前没有可选项。'}</p>
            )}
            {matches.map((option) => (
              <button
                type="button"
                key={option.value}
                disabled={disabled || option.disabled}
                aria-pressed={option.value === value}
                onClick={() => choose(option)}
              >
                <span>
                  {option.title || option.label}
                  {option.detail && <small>{option.detail}</small>}
                </span>
                {option.value === value && <Check size={17} strokeWidth={1.75} aria-hidden />}
              </button>
            ))}
          </div>
        </dialog>
      )}
    </>
  );
}

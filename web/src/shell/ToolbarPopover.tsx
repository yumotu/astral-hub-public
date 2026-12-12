import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useBackLayer } from '../back-navigation';
import './toolbar-popover.css';

/** The toolbar is the positioning parent, so even the leftmost trigger opens inside it. */
export function ToolbarPopover({
  label,
  icon,
  active = false,
  children,
}: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useBackLayer(open, close, 60);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      const target = event.target;
      if (
        target instanceof Node &&
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    }
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="icon-btn toolbar-popover-trigger"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        data-active={active || undefined}
        ref={trigger}
        onClick={() => setOpen(!open)}
      >
        {icon}
      </button>
      {open && (
        <div
          className="toolbar-popover"
          role="dialog"
          aria-label={label}
          id={id}
          ref={panel}
          tabIndex={-1}
        >
          {children(close)}
        </div>
      )}
    </>
  );
}

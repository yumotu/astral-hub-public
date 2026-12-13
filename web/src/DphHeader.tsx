import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Menu, PanelLeft } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { useMediaQuery } from './use-media-query';
import './dph-header.css';

export function DphHeader({
  title,
  host,
  project,
  online,
  actions,
  openNavigation,
  navigationOpen,
  toggleDirectory,
  slot,
}: {
  title: string;
  host?: string;
  project?: string;
  online: boolean;
  actions: ReactNode;
  openNavigation: () => void;
  navigationOpen: boolean;
  toggleDirectory: () => void;
  slot: (node: HTMLDivElement | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const compact = useMediaQuery('(max-width: 920px)');
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useBackLayer(open, close, 49);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Element;
      if (
        !root.current?.contains(target) ||
        target.closest('.dph-header-tools,.mobile-project-navigation')
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        (!event.ctrlKey && !event.metaKey) ||
        event.key.toLowerCase() !== 'f' ||
        !root.current?.getClientRects().length ||
        document.querySelector('dialog[open],[aria-modal="true"]:not([hidden])')
      )
        return;
      const field = root.current.querySelector<HTMLInputElement>('.pi-find-row input');
      const button = root.current.querySelector<HTMLButtonElement>('.pi-find-trigger');
      if (!field && !button) return;
      event.preventDefault();
      setOpen(false);
      if (field) field.select();
      else button?.click();
    };
    document.addEventListener('keydown', find);
    return () => document.removeEventListener('keydown', find);
  }, []);
  return (
    <header
      className="assistant-workspace-heading chat-heading dph-heading"
      ref={root}
      onKeyDown={(event) => {
        if (
          open &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          event.preventDefault();
          close();
        }
      }}
    >
      <button className="mobile-menu icon-btn" aria-label="打开导航" onClick={openNavigation}>
        <Menu size={19} />
      </button>
      <button
        className="mobile-project-navigation icon-btn"
        aria-label="项目与对话"
        aria-expanded={navigationOpen}
        onClick={toggleDirectory}
      >
        <PanelLeft size={18} />
      </button>
      <div className="pi-heading-info">
        <h1>
          <button
            type="button"
            className="dph-title"
            ref={trigger}
            aria-expanded={open}
            aria-label={'对话信息与更多操作，' + title}
            onClick={() => setOpen((v) => !v)}
          >
            <span>{title}</span>
            <ChevronDown size={14} />
          </button>
        </h1>
        <small className="pi-model-status">
          DPH
          <span data-online={online} />
          {!host ? '选择工作区' : online ? '在线' : '未连接'}
        </small>
      </div>
      <div className="dph-header-tools" ref={slot} />
      <div className="dph-header-extra" data-open={open}>
        {open && (
          <section aria-label="对话信息">
            <strong>{title}</strong>
            <p>主机 · {host || '未连接'}</p>
            <p>工作区 · {project || '未选择'}</p>
          </section>
        )}
        {compact && actions}
      </div>
      {!compact && actions}
    </header>
  );
}

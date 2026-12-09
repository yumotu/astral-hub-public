import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { COMPACT_LAYOUT, useMediaQuery } from './use-media-query';
import { useMobilePanels } from './MobilePanels';
import './page-section-panel.css';

export type PageSection = {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  count?: number;
};

// 手机上页面的栏目面板：代替顶部的栏目标签行，从右侧滑出。
// 页面同时登记顶栏按钮的文字（trigger）和面板标题（title），由壳层画在顶栏上。
// sections 是栏目列表；不传 sections 时把 children 作为面板内容（打开时才挂载）。
// 宽于 768px 时不渲染任何内容，页面照常显示自己的标签行。
export function PageSectionPanel({
  title,
  trigger,
  badge = 0,
  sections,
  active,
  onSelect,
  leading,
  children,
}: {
  title: string;
  trigger: string;
  badge?: number;
  sections?: PageSection[];
  active?: string;
  onSelect?: (id: string) => void;
  leading?: ReactNode;
  children?: ReactNode;
}) {
  const { panel, displayPanel, setPanel, registerSections, unregisterSections } = useMobilePanels();
  const compact = useMediaQuery(COMPACT_LAYOUT);
  const drawerRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const key = JSON.stringify([title, trigger, badge]);
  useEffect(() => {
    if (!compact) return;
    registerSections({ key, label: trigger, title, badge });
    return () => unregisterSections(key);
  }, [compact, key, title, trigger, badge, registerSections, unregisterSections]);

  useLayoutEffect(() => {
    const drawer = drawerRef.current;
    // Only move focus when the gesture commits, after the drawer becomes interactive.
    if (compact && panel === 'sections') {
      const button = closeRef.current;
      if (!drawer || !button) return;
      returnFocus.current =
        drawer.closest('.workspace')?.querySelector<HTMLButtonElement>('.page-section-trigger') ?? null;
      const opener = document.activeElement;
      button.focus({ preventScroll: true });
      if (document.activeElement === button || getComputedStyle(drawer).visibility !== 'hidden') return;

      // Reduced motion can leave a brief visibility transition before the button accepts focus.
      const focusAfterTransition = (event: TransitionEvent) => {
        if (event.target === drawer && event.propertyName === 'visibility' && document.activeElement === opener) {
          button.focus({ preventScroll: true });
        }
      };
      drawer.addEventListener('transitionend', focusAfterTransition);
      return () => drawer.removeEventListener('transitionend', focusAfterTransition);
    }

    const triggerButton = returnFocus.current;
    returnFocus.current = null;
    const focused = document.activeElement;
    // Keep any focus already moved by the destination after a selection.
    if (
      compact && panel === null &&
      (focused === document.body || focused === scrimRef.current || drawer?.contains(focused))
    ) {
      triggerButton?.focus({ preventScroll: true });
    }
  }, [compact, panel]);
  if (!compact) return null;
  const open = displayPanel === 'sections';
  return (
    <>
      <button
        ref={scrimRef}
        type="button"
        className={`page-section-scrim${open ? ' is-open' : ''}`}
        tabIndex={open ? 0 : -1}
        aria-hidden={!open}
        aria-label="关闭栏目面板"
        onClick={() => setPanel(null)}
      />
      <div className="page-section-viewport">
        <aside
          ref={drawerRef}
          className={`page-section-panel${open ? ' is-open' : ''}`}
          aria-label={title}
          aria-hidden={!open}
          inert={!open}
        >
          <header className="page-section-panel-header">
            <button
              ref={closeRef}
              type="button"
              className="icon-btn"
              aria-label="收起栏目面板"
              onClick={() => setPanel(null)}
            >
              <X size={19} />
            </button>
            <h2>{title}</h2>
          </header>
          <div className="page-section-panel-body">
            {leading}
            {sections
              ? sections.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    className={`page-section-item${section.id === active ? ' is-active' : ''}`}
                    aria-current={section.id === active ? 'true' : undefined}
                    onClick={() => {
                      setPanel(null);
                      onSelect?.(section.id);
                    }}
                  >
                    {section.icon && (
                      <span className="page-section-item-icon" aria-hidden="true">
                        {section.icon}
                      </span>
                    )}
                    <span className="page-section-item-copy">
                      <b>{section.label}</b>
                      {section.description && <small>{section.description}</small>}
                    </span>
                    {typeof section.count === 'number' && (
                      <span className="page-section-item-count">{section.count}</span>
                    )}
                  </button>
                ))
              : open
                ? children
                : null}
          </div>
        </aside>
      </div>
    </>
  );
}

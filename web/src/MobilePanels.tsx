import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  FULL_SCREEN_RANGE,
  gestureRange,
  panelDrag,
  swipeStartPanel,
  swipePanel,
} from '../../shared/mobile-navigation.mjs';
import './mobile-navigation.css';
import { backLayers, useBackLayer } from './back-navigation';
import { useMobileViewport } from './mobile-viewport';
import { lockBodyScroll } from './scroll-lock';
import { Smartphone } from 'lucide-react';
// sections 是页面自己的栏目面板：手机上代替顶部的栏目标签行，从右侧滑出。
type Panel = 'workspace' | 'conversations' | 'sections' | null;
// 页面向壳层登记的内容：顶栏按钮显示的文字，以及它打开的面板标题。
export type PageSectionTrigger = { key: string; label: string; title: string; badge: number };
const storageKey = 'astral.mobile.gestureRange';
// 页面上展开着的下拉菜单：系统返回键和滑动都先把它们当作最上层。
const OPEN_MENU_SELECTOR =
  'details.assistant-options[open],details.notification-center[open],details.thinking-picker[open],details.session-telemetry[open]';
// 弹窗与抽屉的遮罩、浮层容器。外壳自己的三个遮罩不在其中：在它们上面滑动用来收起面板。
const OVERLAY_TARGET =
  '[class*="-backdrop"],[class*="-overlay"],[class*="-scrim"]:not(.nav-scrim):not(.project-navigation-scrim):not(.page-section-scrim)';
const Context = createContext<{
  panel: Panel;
  displayPanel: Panel;
  setPanel: (panel: Panel) => void;
  setConversationsAvailable: (available: boolean) => void;
  range: number;
  setRange: (range: number) => void;
  sectionTrigger: PageSectionTrigger | null;
  registerSections: (trigger: PageSectionTrigger) => void;
  unregisterSections: (key: string) => void;
} | null>(null);
export function MobilePanelsProvider({ children }: { children: ReactNode }) {
  useMobileViewport();
  const [panel, setPanel] = useState<Panel>(null);
  const [drag, setDrag] = useState<{ panel: Panel; offset: number; progress: number } | null>(null);
  const [available, setAvailable] = useState(false);
  const [sectionTrigger, setSectionTrigger] = useState<PageSectionTrigger | null>(null);
  const registerSections = useCallback((trigger: PageSectionTrigger) => {
    setSectionTrigger((previous) => (previous?.key === trigger.key ? previous : trigger));
  }, []);
  const unregisterSections = useCallback((key: string) => {
    setSectionTrigger((previous) => (previous?.key === key ? null : previous));
  }, []);
  // 没有保存过选择的设备默认用「全屏」；自己选过边缘范围或关闭的保持原样。
  const [range, setRangeState] = useState(() => {
    try {
      return gestureRange(localStorage.getItem(storageKey) ?? FULL_SCREEN_RANGE);
    } catch {
      return FULL_SCREEN_RANGE;
    }
  });
  const setRange = useCallback((value: number) => {
    const next = gestureRange(value);
    setRangeState(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {}
  }, []);
  const current = useRef({ panel, available, range, sections: !!sectionTrigger });
  current.current = { panel, available, range, sections: !!sectionTrigger };
  useEffect(() => {
    let start: {
      x: number;
      y: number;
      at: number;
      header: boolean;
      conversation: boolean;
      panel: Panel;
      candidate: string;
      locked: Panel;
      size: number;
    } | null = null;
    let suppressClickUntil = 0;
    const selected = () => {
      const selection = window.getSelection();
      return !!selection && !selection.isCollapsed;
    };
    // 可以横向滚动的区域（表格、日历、代码）里，左右滑动留给内容自己。
    const scrollsSideways = (target: Element) => {
      for (let node: Element | null = target; node && node !== document.body; node = node.parentElement) {
        if (node.scrollWidth <= node.clientWidth + 1) continue;
        const { overflowX } = getComputedStyle(node);
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
      return false;
    };
    // 「全屏」档从页面任意位置起手，但浮层打开时不起手：这时的滑动属于浮层自己
    // （滚动浮层内容、点遮罩关闭）。外壳自己的三个遮罩不算，在它们上面滑动仍然可以收起面板。
    const onOverlay = (target: Element) =>
      !!target.closest(OVERLAY_TARGET) ||
      [...document.querySelectorAll('[aria-modal="true"]')].some((node) => node.getClientRects().length > 0) ||
      [...document.querySelectorAll(OPEN_MENU_SELECTOR)].some((node) => node.getBoundingClientRect().height > 0);
    // 左滑打开的右侧面板：页面登记的栏目面板优先，其次是助手页的项目与对话。
    const rightPanel = () => (current.current.sections ? 'sections' : 'conversations');
    const hasRightPanel = () => current.current.sections || current.current.available;
    const cancel = () => {
      start = null;
      setDrag(null);
    };
    const touchStart = (event: TouchEvent) => {
      cancel();
      if (
        event.touches.length !== 1 ||
        selected() ||
        document.documentElement.dataset.keyboard === 'open'
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        !target ||
        target.closest(
          'input,textarea,select,[contenteditable="true"],[role="slider"],.cm-editor,pre,table,[role="dialog"],[data-no-panel-swipe]',
        )
      )
        return;
      const { clientX: x, clientY: y } = event.touches[0];
      const state = current.current;
      const header = !!target.closest('.assistant-workspace-heading,.topbar');
      const conversation = !!target.closest('[data-conversation-swipe],[data-panel-swipe]');
      const fullScreen = innerWidth <= 768 && state.range === FULL_SCREEN_RANGE;
      // 「全屏」档从页面任意位置起手，按钮和卡片上也一样；其余档位不在按钮上起手。
      if (!fullScreen && !state.panel && target.closest('button,a,summary')) return;
      if (fullScreen && (scrollsSideways(target) || onOverlay(target))) return;
      const candidate = swipeStartPanel({
        panel: state.panel,
        width: innerWidth,
        startX: x,
        conversationsAvailable: hasRightPanel(),
        fromHeader: header,
        fromConversation: conversation,
        range: state.range,
        rightPanel: rightPanel(),
      });
      if (!candidate || y < 16 || y > innerHeight - 24) return;
      start = {
        x,
        y,
        at: Date.now(),
        header,
        conversation,
        panel: state.panel,
        candidate,
        locked: null,
        size: 0,
      };
    };
    const touchMove = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1 || selected() || current.current.panel !== start.panel) {
        cancel();
        return;
      }
      const t = event.touches[0],
        dx = t.clientX - start.x,
        dy = t.clientY - start.y;
      if (!start.locked) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
          cancel();
          return;
        }
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const side =
          start.candidate === 'full'
            ? dx > 0
              ? 'workspace'
              : rightPanel()
            : ['header', 'conversation'].includes(start.candidate)
              ? dx > 0
                ? 'workspace'
                : rightPanel()
              : start.candidate === 'conversations' && !current.current.available
                ? 'sections'
                : start.candidate;
        if (
          (side === 'workspace' && innerWidth > 768) ||
          (side === 'conversations' && !current.current.available) ||
          (side === 'sections' && !current.current.sections) ||
          (!start.panel &&
            ((side === 'workspace' && dx < 0) || (side !== 'workspace' && dx > 0)))
        ) {
          cancel();
          return;
        }
        start.locked = side as Panel;
        const element = document.querySelector(
          side === 'workspace'
            ? '.sidebar'
            : side === 'sections'
              ? '.page-section-panel'
              : '.project-conversation-list',
        );
        start.size =
          element?.getBoundingClientRect().width ||
          (side === 'workspace' ? 240 : Math.min(310, innerWidth - 36));
      }
      if (event.cancelable) event.preventDefault();
      setDrag({
        panel: start.locked,
        ...panelDrag({ panel: start.locked, open: !!start.panel, dx, size: start.size }),
      });
    };
    const touchEnd = (event: TouchEvent) => {
      const gesture = start;
      cancel();
      if (!gesture || !event.changedTouches.length || current.current.panel !== gesture.panel)
        return;
      const t = event.changedTouches[0];
      const next = swipePanel({
        panel: gesture.panel,
        width: innerWidth,
        startX: gesture.x,
        startY: gesture.y,
        endX: t.clientX,
        endY: t.clientY,
        duration: Date.now() - gesture.at,
        fromHeader: gesture.header,
        fromConversation: gesture.conversation,
        range: current.current.range,
        blocked: selected(),
        conversationsAvailable: hasRightPanel(),
        rightPanel: rightPanel(),
      });
      if (gesture.locked) {
        if (event.cancelable) event.preventDefault();
        suppressClickUntil = Date.now() + 300;
      }
      setPanel(
        (next === 'conversations' && !current.current.available ? rightPanel() : (next as Panel)),
      );
    };
    const click = (event: MouseEvent) => {
      if (Date.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancel();
        setPanel(null);
      }
    };
    const resize = () => {
      cancel();
      if (
        ((current.current.panel === 'workspace' || current.current.panel === 'sections') &&
          innerWidth > 768) ||
        innerWidth > 1000
      )
        setPanel(null);
    };
    window.addEventListener('touchstart', touchStart, { capture: true, passive: true });
    window.addEventListener('touchmove', touchMove, { capture: true, passive: false });
    window.addEventListener('touchend', touchEnd, { capture: true, passive: false });
    window.addEventListener('touchcancel', cancel, true);
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('touchstart', touchStart, true);
      window.removeEventListener('touchmove', touchMove, true);
      window.removeEventListener('touchend', touchEnd, true);
      window.removeEventListener('touchcancel', cancel, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', resize);
    };
  }, []);
  useEffect(() => {
    if (!available) {
      setDrag(null);
      setPanel((p) => (p === 'conversations' ? null : p));
    }
  }, [available]);
  // 页面离开或不再提供栏目面板时，收起已经打开的栏目面板。
  useEffect(() => {
    if (!sectionTrigger) {
      setDrag(null);
      setPanel((p) => (p === 'sections' ? null : p));
    }
  }, [sectionTrigger]);
  const displayPanel = drag?.panel || panel;
  useBackLayer(
    !!displayPanel,
    () => {
      setDrag(null);
      setPanel(null);
    },
    80,
  );
  useEffect(() => {
    const menu = backLayers.register(() => {
      const details = [
        ...document.querySelectorAll<HTMLDetailsElement>(OPEN_MENU_SELECTOR),
      ].filter((node) => node.getBoundingClientRect().height > 0);
      const top = details.at(-1);
      if (!top) return false;
      top.open = false;
      top.querySelector<HTMLElement>('summary')?.focus();
    }, 95);
    const back = (event: Event) => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) {
        selection.removeAllRanges();
        event.preventDefault();
        return;
      }
      if (backLayers.handle()) event.preventDefault();
    };
    window.addEventListener('astral-native-back', back);
    return () => {
      menu();
      window.removeEventListener('astral-native-back', back);
    };
  }, []);
  useEffect(() => {
    if (!displayPanel) return;
    return lockBodyScroll();
  }, [displayPanel]);
  const value = useMemo(
    () => ({
      panel,
      displayPanel,
      setPanel,
      setConversationsAvailable: setAvailable,
      range,
      setRange,
      sectionTrigger,
      registerSections,
      unregisterSections,
    }),
    [
      panel,
      displayPanel,
      range,
      setRange,
      sectionTrigger,
      registerSections,
      unregisterSections,
    ],
  );
  return (
    <Context.Provider value={value}>
      <div
        className="mobile-panels-root"
        data-panel-dragging={drag ? '' : undefined}
        style={
          {
            '--panel-drag-offset': drag ? `${drag.offset}px` : undefined,
            '--panel-scrim-opacity': drag?.progress,
          } as CSSProperties
        }
      >
        {children}
      </div>
    </Context.Provider>
  );
}
// 页面组件在独立演示页里也会渲染，那里没有壳层；用这个版本取不到时得到 null。
export function useOptionalMobilePanels() {
  return useContext(Context);
}
export function useMobilePanels() {
  const value = useContext(Context);
  if (!value) throw new Error('MobilePanelsProvider is required');
  return value;
}
export function MobileNavigationSettings() {
  const { range, setRange } = useMobilePanels();
  return (
    <section className="surface" aria-label="手机手势设置">
      <div className="section-title">
        <Smartphone size={21} />
        <h2>手机导航</h2>
        <span className="tag">当前设备 · 立即生效</span>
      </div>
      <label className="field-label" htmlFor="mobile-gesture-range">
        滑动范围
      </label>
      <select
        id="mobile-gesture-range"
        className="standard-input"
        value={range}
        onChange={(e) => setRange(Number(e.target.value))}
      >
        <option value={FULL_SCREEN_RANGE}>全屏 · 推荐</option>
        <option value={24}>边缘 · 24px</option>
        <option value={40}>边缘 · 40px</option>
        <option value={64}>边缘 · 64px</option>
        <option value={0}>关闭滑动，使用导航按钮</option>
      </select>
      <p className="field-help">
        {range === FULL_SCREEN_RANGE
          ? '手机上在页面任意位置右滑打开星屿导航，左滑打开当前页面的栏目面板（智能助手页是项目与对话记录），从按钮和卡片上开始也可以。最外侧16px留给系统返回；输入框、选中文字、代码、表格和可以横向滚动的区域不触发。'
          : '助手对话正文中，右滑打开星屿插件导航，左滑打开项目与对话记录；无需从边缘开始。其他页面使用上述边缘范围，顶栏空白处也可滑动。最外侧16px留给系统返回，输入框、选中文字、代码和表格不触发。'}
      </p>
      {range === FULL_SCREEN_RANGE ? (
        <div className="mobile-gesture-diagram is-full-screen" aria-hidden="true">
          <span>整个页面都可以左右滑动</span>
        </div>
      ) : (
        range > 0 && (
          <div className="mobile-gesture-diagram" aria-hidden="true">
            <i style={{ width: range }} />
            <span>助手正文均可左右滑动</span>
            <i style={{ width: range }} />
          </div>
        )
      )}
    </section>
  );
}

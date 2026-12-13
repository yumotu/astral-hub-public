import { useRef, type TouchEvent } from 'react';
import { useOptionalMobilePanels } from './MobilePanels';
import { swipePanel, SYSTEM_BACK_EDGE } from '../../shared/mobile-navigation.mjs';

const blocked =
  'input,textarea,button,select,a,summary,pre,code,video,table,[contenteditable=true],[role=slider],[data-no-panel-swipe]';
function selecting() {
  return window.getSelection()?.isCollapsed === false;
}
function canStart(e: TouchEvent<HTMLElement>) {
  if (e.touches.length !== 1 || selecting() || document.documentElement.dataset.keyboard === 'open')
    return false;
  const touch = e.touches[0];
  if (
    touch.clientX < SYSTEM_BACK_EDGE ||
    touch.clientX > window.innerWidth - SYSTEM_BACK_EDGE ||
    touch.clientY < 16 ||
    touch.clientY > innerHeight - 24
  )
    return false;
  const el = e.target as Element;
  if (el.closest(blocked)) return false;
  for (let n: Element | null = el; n && n !== e.currentTarget; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX))
      return false;
  }
  return true;
}
export function usePaSwipe(active: boolean, close: boolean, action: () => void) {
  const panels = useOptionalMobilePanels();
  const range = panels?.range ?? -1;
  const start = useRef<{ startX: number; startY: number; at: number; id: number } | null>(null);
  const reset = () => {
    start.current = null;
  };
  return {
    onTouchStart(e: TouchEvent<HTMLElement>) {
      reset();
      if (!active || !range || panels?.displayPanel || !canStart(e)) return;
      const t = e.touches[0];
      start.current = { startX: t.clientX, startY: t.clientY, at: Date.now(), id: t.identifier };
    },
    onTouchMove(e: TouchEvent<HTMLElement>) {
      const s = start.current;
      if (!s) return;
      const t = e.touches[0];
      if (
        e.touches.length !== 1 ||
        selecting() ||
        t.identifier !== s.id ||
        Math.abs(t.clientY - s.startY) > Math.max(12, Math.abs(t.clientX - s.startX))
      )
        reset();
    },
    onTouchEnd(e: TouchEvent<HTMLElement>) {
      const s = start.current;
      reset();
      if (!active || !s || e.touches.length || selecting() || panels?.displayPanel) return;
      const t = e.changedTouches[0];
      if (!t || t.identifier !== s.id) return;
      const result = swipePanel({
        ...s,
        panel: close ? 'conversations' : null,
        width: innerWidth,
        endX: t.clientX,
        endY: t.clientY,
        duration: Date.now() - s.at,
        conversationsAvailable: true,
        fromConversation: false,
        range,
        rightPanel: 'conversations',
      });
      if (close ? result === null : result === 'conversations') action();
    },
    onTouchCancel: reset,
  };
}

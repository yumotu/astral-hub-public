import { useRef, type MouseEvent, type TouchEvent } from 'react';
import { useOptionalMobilePanels } from './MobilePanels';
import {
  FULL_SCREEN_RANGE,
  swipePanel,
  SYSTEM_BACK_EDGE,
} from '../../shared/mobile-navigation.mjs';

const blocked =
  'input,textarea,select,a,summary,pre,code,video,table,[contenteditable=true],[role=slider],[data-no-panel-swipe]';
const readOnlyCard =
  'button.pa-inline[data-kind],button.pa-resource-target,.pa-minute button:first-child';
function selecting() {
  return window.getSelection()?.isCollapsed === false;
}
function canStart(e: TouchEvent<HTMLElement>, range: number) {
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
  // Mobile browsers may retarget a nearby touch to a whole source card.
  // A deliberate horizontal drag on a read-only card is distinct from a tap.
  const button = el.closest('button');
  if (button && (range !== FULL_SCREEN_RANGE || !button.matches(readOnlyCard))) return false;
  for (let n: Element | null = el; n && n !== e.currentTarget; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX))
      return false;
  }
  return true;
}
export function usePaSwipe(active: boolean, close: boolean, action: () => void) {
  const panels = useOptionalMobilePanels();
  const range = panels?.range ?? -1;
  const ignoreTap = useRef(0);
  const start = useRef<{ startX: number; startY: number; at: number; id: number } | null>(null);
  const reset = () => {
    start.current = null;
  };
  return {
    onTouchStart(e: TouchEvent<HTMLElement>) {
      reset();
      if (!active || !range || panels?.displayPanel || !canStart(e, range)) return;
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
      if (close ? result === null : result === 'conversations') {
        if ((e.target as Element).closest(readOnlyCard)) ignoreTap.current = Date.now() + 300;
        action();
      }
    },
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (
        e.detail &&
        Date.now() < ignoreTap.current &&
        (e.target as Element).closest(readOnlyCard)
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onTouchCancel: reset,
  };
}

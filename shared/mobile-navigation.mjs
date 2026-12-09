// Leave the outer 16 CSS pixels to Android/browser system-back gestures.
export const SYSTEM_BACK_EDGE = 16;
// 「全屏」档：手机上整个页面都可以起手，不再限定在边缘。
export const FULL_SCREEN_RANGE = -1;
const RANGES = [FULL_SCREEN_RANGE, 0, 24, 40, 64];
export function gestureRange(value) {
  const n = Number(value);
  return RANGES.includes(n) ? n : FULL_SCREEN_RANGE;
}
export function swipeStartPanel({
  panel,
  width,
  startX,
  conversationsAvailable,
  fromHeader = false,
  fromConversation = false,
  range = 40,
  blocked = false,
  rightPanel,
}) {
  if (blocked || width > 1000 || !gestureRange(range)) return null;
  if (startX < SYSTEM_BACK_EDGE || startX > width - SYSTEM_BACK_EDGE) return null;
  if (panel) return panel;
  // 手机上的「全屏」档：向右滑打开导航，向左滑打开当前页面的右侧面板，起点不限。
  if (width <= 768 && gestureRange(range) === FULL_SCREEN_RANGE) return 'full';
  // 手机以外的宽度没有「全屏」档，按标准边缘范围处理。
  const edge = gestureRange(range) === FULL_SCREEN_RANGE ? 40 : range;
  if (fromConversation) return 'conversation';
  if (width <= 768 && startX <= SYSTEM_BACK_EDGE + edge) return 'workspace';
  if (conversationsAvailable && startX >= width - SYSTEM_BACK_EDGE - edge) return 'conversations';
  return fromHeader ? 'header' : null;
}
export function panelDrag({ panel, open, dx, size }) {
  const direction = panel === 'workspace' ? -1 : 1;
  const offset = Math.min(size, Math.max(0, (open ? 0 : size) + dx * direction));
  return { offset: offset ? offset * direction : 0, progress: 1 - offset / size };
}
export function swipePanel({
  panel,
  width,
  startX,
  startY,
  endX,
  endY,
  duration,
  conversationsAvailable,
  fromHeader = false,
  fromConversation = false,
  blocked = false,
  range = 40,
  rightPanel,
}) {
  const dx = endX - startX,
    dy = endY - startY;
  if (
    !swipeStartPanel({
      panel,
      width,
      startX,
      conversationsAvailable,
      fromHeader,
      fromConversation,
      range,
      blocked,
      rightPanel,
    }) ||
    width > 1000 ||
    duration > 650 ||
    Math.abs(dx) < 48 ||
    Math.abs(dx) < Math.abs(dy) * 1.5
  )
    return panel;
  if (width <= 768 && gestureRange(range) === FULL_SCREEN_RANGE) {
    if (panel === 'workspace') return dx < 0 ? null : panel;
    if (panel) return dx > 0 ? null : panel;
    if (dx > 0) return 'workspace';
    return rightPanel ?? (conversationsAvailable ? 'conversations' : null) ?? panel;
  }
  const edge = gestureRange(range) === FULL_SCREEN_RANGE ? 40 : range;
  if (panel === 'workspace') return dx < 0 ? null : panel;
  if (panel === 'conversations') return dx > 0 ? null : panel;
  if (dx > 0 && width <= 768 && (startX <= SYSTEM_BACK_EDGE + edge || fromHeader || fromConversation))
    return 'workspace';
  if (
    dx < 0 &&
    conversationsAvailable &&
    (startX >= width - SYSTEM_BACK_EDGE - edge || fromHeader || fromConversation)
  )
    return 'conversations';
  return panel;
}

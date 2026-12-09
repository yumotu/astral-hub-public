// 计数式页面滚动锁：多个模态（命令面板、抽屉、邮件弹层等）叠加时各自加锁，
// 最后一个释放才恢复加锁前的 overflow，避免先后顺序把页面永久锁死。
let locks = 0;
let saved = '';

export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  const body = document.body;
  if (locks === 0) {
    saved = body.style.overflow;
    body.style.overflow = 'hidden';
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) body.style.overflow = saved;
  };
}

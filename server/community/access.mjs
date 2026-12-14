import { fail } from '../accounts.mjs';

export function createRateLimit() {
  const windows = new Map();
  function limit(key, max, span = 60000) {
    const now = Date.now();
    if (windows.size > 2000) for (const [k, v] of windows) if (v.until <= now) windows.delete(k);
    const w = windows.get(key);
    if (w && w.until > now) {
      if (w.count >= max) throw fail(429, '请求较多，请稍后再试。');
      w.count++;
    } else {
      if (windows.size > 4000) throw fail(429, '请求较多，请稍后再试。');
      windows.set(key, { count: 1, until: now + span });
    }
  }
  return limit;
}
export function requireUser(actor) {
  if (!actor?.id) throw fail(401, '请先登录独立账号。');
}

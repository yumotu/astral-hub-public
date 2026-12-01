const DEFAULT_INTERVAL_MS = 15000;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_FAILURE_LIMIT = 3;

function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Keep a sidecar that shares an application's network namespace attached to
 * the current application container. Docker does not move a running
 * container into the new namespace when the application container restarts.
 * A failed health probe makes the sidecar exit so its restart policy creates
 * it again in the current namespace.
 */
export function createAppHealthWatchdog({
  url = '',
  fetchImpl = fetch,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  failureLimit = DEFAULT_FAILURE_LIMIT,
  onFailure = async () => {},
} = {}) {
  const interval = positive(intervalMs, DEFAULT_INTERVAL_MS);
  const timeout = positive(timeoutMs, DEFAULT_TIMEOUT_MS);
  const limit = Math.max(1, Math.floor(positive(failureLimit, DEFAULT_FAILURE_LIMIT)));
  let timer = null;
  let stopped = false;
  let failures = 0;
  let checking = null;

  async function check() {
    if (!url || stopped) return { ok: true, skipped: true };
    if (checking) return checking;
    checking = (async () => {
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeout) });
        if (!response.ok) throw Error(`health status ${response.status}`);
        failures = 0;
        return { ok: true, failures: 0 };
      } catch (error) {
        failures += 1;
        if (failures >= limit) await onFailure(error, failures);
        return { ok: false, failures, error };
      } finally {
        checking = null;
      }
    })();
    return checking;
  }

  return {
    start() {
      if (!url || timer || stopped) return;
      timer = setInterval(() => void check(), interval);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    check,
    failures: () => failures,
  };
}

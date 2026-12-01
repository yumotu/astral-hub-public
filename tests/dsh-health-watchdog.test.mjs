import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppHealthWatchdog } from '../deploy/dsh/app-health-watchdog.mjs';

test('application health watchdog tolerates transient failures and resets its counter', async () => {
  const responses = [new Response('', { status: 503 }), new Response('', { status: 200 })];
  let restarts = 0;
  const watchdog = createAppHealthWatchdog({
    url: 'http://127.0.0.1:8787/api/health',
    fetchImpl: async () => responses.shift(),
    failureLimit: 2,
    onFailure: async () => {
      restarts++;
    },
  });
  assert.equal((await watchdog.check()).ok, false);
  assert.equal(watchdog.failures(), 1);
  assert.equal((await watchdog.check()).ok, true);
  assert.equal(watchdog.failures(), 0);
  assert.equal(restarts, 0);
  watchdog.stop();
});

test('application health watchdog requests a sidecar restart after consecutive failures', async () => {
  let restarts = 0;
  const watchdog = createAppHealthWatchdog({
    url: 'http://127.0.0.1:8787/api/health',
    fetchImpl: async () => new Response('', { status: 503 }),
    failureLimit: 2,
    onFailure: async (_error, failures) => {
      assert.equal(failures, 2);
      restarts++;
      watchdog.stop();
    },
  });
  await watchdog.check();
  await watchdog.check();
  assert.equal(restarts, 1);
  assert.equal(watchdog.failures(), 2);
});

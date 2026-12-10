import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createYushe } from '../server/yushe.mjs';

const endpoint = 'https://bridge.example.invalid';
const token = 'synthetic-yushe-limits-test-token';
const maxBytes = 1024 * 1024;

function service(t, fetch) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return createYushe(db, { token, fetch });
}

async function configure(yushe, owner, mode = 'bridge') {
  assert.equal(await yushe.handle(
    { method: 'PUT' },
    new URL('http://app.example.invalid/api/yushe'),
    (status) => assert.equal(status, 200),
    { id: owner },
    () => ({ endpoint, mode }),
  ), true);
}

function responseOfSize(size, { headers, status } = {}) {
  const padding = new Uint8Array(64 * 1024).fill(32);
  const json = new TextEncoder().encode('{"ok":true}');
  let remaining = size - json.length;
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(json); },
    pull(controller) {
      if (!remaining) {
        controller.close();
        return;
      }
      const count = Math.min(remaining, padding.length);
      remaining -= count;
      controller.enqueue(padding.subarray(0, count));
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return {
    response: new Response(stream, { headers, status }),
    cancelled: () => cancelled,
  };
}

test('Yushe parses up to the decoded byte limit and cancels larger success and error bodies', async (t) => {
  const exact = responseOfSize(maxBytes);
  const noLength = responseOfSize(maxBytes + 1);
  const understated = responseOfSize(maxBytes + 1, { headers: { 'Content-Length': '11' }, status: 422 });
  const next = [exact.response, noLength.response, understated.response];
  const yushe = service(t, async () => next.shift() ?? Response.json({ recovered: true }));
  await configure(yushe, 'owner');

  assert.deepEqual(await yushe.memory('owner'), { ok: true });
  assert.equal(exact.cancelled(), false);
  await assert.rejects(yushe.memory('owner'), { status: 502, message: '鱼社桥接响应过大。' });
  assert.equal(noLength.cancelled(), true);
  await assert.rejects(yushe.memory('owner'), { status: 502, message: '鱼社桥接响应过大。' });
  assert.equal(understated.cancelled(), true);
  assert.deepEqual(await yushe.memory('owner'), { recovered: true });
});

test('Yushe shares one deadline across headers and body and frees slots after abort', async (t) => {
  const calls = [];
  const yushe = service(t, (_url, { signal }) => {
    if (calls.length === 4) return Response.json({ recovered: true });
    return new Promise((resolve, reject) => {
      calls.push({ signal, resolve });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  await configure(yushe, 'owner');
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const failures = Array.from({ length: 4 }, () => assert.rejects(yushe.memory('owner'), { status: 504 }));
  await assert.rejects(yushe.memory('owner'), { status: 429 });

  t.mock.timers.tick(10_000);
  assert.ok(calls.every(({ signal }) => !signal.aborted));
  let cancelled = false;
  calls[1].resolve(new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"ok":')); },
    cancel() {
      cancelled = true;
      return new Promise(() => {});
    },
  })));
  await Promise.resolve();

  t.mock.timers.tick(4_999);
  assert.ok(calls.every(({ signal }) => !signal.aborted));
  t.mock.timers.tick(1);
  await Promise.all(failures);
  assert.ok(calls.every(({ signal }) => signal.aborted));
  assert.equal(cancelled, true);
  const recovered = await Promise.all(Array.from({ length: 4 }, () => yushe.memory('owner')));
  assert.deepEqual(recovered, Array.from({ length: 4 }, () => ({ recovered: true })));
});

test('Yushe shares admission across service instances and holds slots while bodies are pending', async (t) => {
  const calls = [];
  const pending = [];
  const fetch = async () => {
    let controller;
    const stream = new ReadableStream({ start(value) { controller = value; } });
    calls.push({
      finish() {
        controller.enqueue(new TextEncoder().encode('{"ok":true}'));
        controller.close();
      },
      fail() { controller.error(new Error('synthetic read failure')); },
    });
    return new Response(stream);
  };
  const first = service(t, fetch);
  const second = service(t, fetch);
  t.after(async () => {
    for (const call of calls) call.fail();
    await Promise.allSettled(pending);
  });
  for (const [yushe, owner] of [[first, 'a'], [second, 'a'], [first, 'b'], [second, 'c'], [second, 'd'], [first, 'e']])
    await configure(yushe, owner);
  await configure(second, 'demo', 'demo');

  function start(yushe, owner) {
    const operation = yushe.memory(owner);
    pending.push(operation);
    return operation;
  }
  for (let i = 0; i < 4; i++) start(i % 2 ? first : second, 'a');
  await assert.rejects(first.health('a'), { status: 429 });
  assert.equal(first.view('a').state, 'unconfigured');
  assert.equal(calls.length, 4);

  for (const [yushe, owner] of [[first, 'b'], [second, 'c'], [second, 'd']])
    for (let i = 0; i < 4; i++) start(yushe, owner);
  await assert.rejects(first.memory('e'), { status: 429 });
  assert.equal(calls.length, 16);
  assert.equal((await second.memory('demo')).source, 'demo');

  const readFailure = assert.rejects(pending[0], { status: 502 });
  calls[0].fail();
  await readFailure;
  const otherAccount = start(first, 'e');
  assert.equal(calls.length, 17);
  calls.at(-1).finish();
  assert.deepEqual(await otherAccount, { ok: true });
  const sameAccount = start(first, 'a');
  assert.equal(calls.length, 18);
  calls.at(-1).finish();
  assert.deepEqual(await sameAccount, { ok: true });

  for (const call of calls.slice(1, 16)) call.finish();
  assert.equal((await Promise.all(pending.slice(1))).length, 17);
});

test('Yushe preserves bounded upstream errors and the empty JSON fallback', async (t) => {
  const next = [
    Response.json({ error: '需要验证' }, { status: 401 }),
    Response.json({ error: '桥接不可用' }, { status: 503 }),
    new Response(null, { status: 204 }),
    new Response('not JSON'),
  ];
  const yushe = service(t, async () => {
    if (!next.length) throw new Error('synthetic transport failure');
    return next.shift();
  });
  await configure(yushe, 'owner');
  await assert.rejects(yushe.memory('owner'), { status: 401, message: '需要验证' });
  await assert.rejects(yushe.memory('owner'), { status: 502, message: '桥接不可用' });
  assert.deepEqual(await yushe.memory('owner'), {});
  assert.deepEqual(await yushe.memory('owner'), {});
  await assert.rejects(yushe.memory('owner'), { status: 502, message: '鱼社桥接暂时不可用，请检查桥接服务和网络。' });
});

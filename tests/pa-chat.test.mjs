import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../server/index.mjs';
import { completion } from '../shared/ai.mjs';
import { createMessageOutbox } from '../shared/message-outbox.mjs';
import { personalChats, mergePaPage, mergePaTurns } from '../web/src/pa-chat.ts';
import { uploadChatFile, fetchChatFile } from '../web/src/chat-file-transport.ts';
import { relevantTurns } from '../server/pa-chat-context.mjs';
const admin = 'isolated-pa-chat-fixture-' + id();
const rooms = 'personal-agent/conversations',
  messages = 'personal-agent/messages';
const ask = (conversationId, input) => ({ conversationId, input, id: id() });
const answer = (text) =>
  Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
const sample = (s, reason = null) =>
  'data: ' +
  JSON.stringify({ choices: [{ delta: { content: s }, finish_reason: reason }] }) +
  '\r\n\r\n';
const stream = (body) =>
  new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const event = (delta) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
const done = 'data: [DONE]\n\n';

async function setup(t, provider = async () => answer('合成答复')) {
  let app, token;
  const calls = [],
    dir = await mkdtemp(join(tmpdir(), 'pa-chat-isolated-'));
  const start = async () => {
    app = await createApp({
      dataDir: dir,
      token: admin,
      startInvestmentScheduler: false,
      startBriefings: false,
      startFocusRadar: false,
      startPersonalSchedules: false,
      startSuperagentDph: false,
      notifications: { start: false },
      piConfig: { url: '', token: '' },
      aiLimits: { perMinute: 250 },
      aiConfig: {
        apiKey: provider ? 'fixture' : '',
        model: 'test',
        fetch: async (url, options) => {
          const { messages, stream, thinking } = JSON.parse(options.body);
          calls.push({ messages, stream, thinking });
          return provider(messages, options.signal);
        },
      },
    });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  };
  const stop = () => new Promise((r) => app.server.close(r));
  await start();
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const http = (route, body, key = token, method = body === undefined ? 'GET' : 'POST', signal) =>
    fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + route, {
      method,
      signal,
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  async function api(...args) {
    const r = await http(...args);
    if (args[0].startsWith('personal-agent/'))
      assert.equal(r.headers.get('cache-control'), 'private, no-store');
    return { code: r.status, ...(await r.json()) };
  }
  const auth = await api(
    'auth/bootstrap',
    {
      adminToken: admin,
      username: 'chatowner',
      displayName: '测试账号',
      password: 'pa-synthetic-account',
    },
    admin,
  );
  assert.equal(auth.code, 201);
  token = auth.token;
  async function newRoom(key = token, uuid = id()) {
    const r = await api(rooms, { id: uuid }, key);
    assert.equal(r.code, 201);
    return r.conversation.id;
  }
  async function wait(msg, state = 'done') {
    for (let i = 0; i < 150; i++) {
      const r = await api(messages + '/' + msg.id);
      assert.equal(r.code, 200);
      if (r.task.status === state) return r.task;
      if (!['queued', 'running'].includes(r.task.status)) assert.fail(JSON.stringify(r.task));
      await sleep(10);
    }
    assert.fail('Timed out waiting for ' + state);
  }
  const member = async () => {
    const invite = await api('auth/invitations', {});
    const result = await api(
      'auth/register',
      {
        invite: invite.code,
        username: 'chatmember',
        displayName: '第二个用户',
        password: 'second-pa-test-user',
      },
      admin,
    );
    assert.equal(result.code, 201);
    return result.token;
  };
  return {
    newRoom,
    api,
    http,
    get settings() {
      return {
        url: 'http://127.0.0.1:' + app.server.address().port,
        model: 'test',
        sessionToken: token,
        token: 'invalid-fallback',
      };
    },
    get server() {
      return app.server;
    },
    wait,
    calls,
    member,
    restart: async () => {
      await stop();
      await start();
    },
    get db() {
      return app.store.db;
    },
  };
}

test('PA owns delivery, ordered context, stream receipts, replay and account isolation across restart', async (t) => {
  const gate = Promise.withResolvers();
  const { api, newRoom, member, wait, calls, restart, db } = await setup(t, async (prompts) => {
    const input = prompts.at(-1).content;
    if (input === '一') await gate.promise;
    return stream(sample('答' + input, 'stop') + done);
  });
  const uid = await newRoom(),
    other = await member(),
    a = ask(uid, '一'),
    b = { ...ask(uid, '二'), thinkingLevel: 'high' };
  assert.equal((await api(rooms, { id: uid })).code, 200);
  assert.equal((await api(rooms, undefined, admin)).code, 401);
  assert.equal((await api(rooms + '/' + uid, undefined, other)).code, 404);
  assert.equal((await api(messages, a, other)).code, 404);
  const schema = db.prepare('PRAGMA schema_version').get();
  const results = await Promise.all(Array.from({ length: 4 }, () => api(messages, a)));
  assert.deepEqual(results.map((x) => x.code).sort(), [200, 200, 200, 202]);
  await wait(a, 'running');
  assert.equal((await api(messages, b)).task.status, 'queued');
  assert.equal((await api(messages, { ...a, input: '另一个问题' })).code, 409);
  assert.equal((await api(messages, { ...a, thinkingLevel: 'high' })).code, 409);
  assert.equal((await api(messages, { ...a, conversationId: await newRoom() })).code, 409);
  assert.equal((await api(messages + '/' + a.id, undefined, other, 'DELETE')).code, 404);
  assert.equal((await api(messages + '/' + a.id, undefined, other)).code, 404);
  assert.equal(calls.length, 1);
  gate.resolve();
  const two = await wait(b);
  assert.equal(two.output, '答二');
  assert.deepEqual(two.sources, [a.id]);
  assert.deepEqual(
    calls[1].messages.slice(1).map((m) => m.content),
    ['一', '答一', '二'],
  );
  assert.equal(calls[0].stream, true);
  assert.deepEqual(
    calls.map((call) => call.thinking.type),
    ['disabled', 'enabled'],
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM ai_usage WHERE source='personal-agent/chat'").get().n,
    2,
  );
  assert.deepEqual(
    (await api(rooms + '/' + uid)).tasks.map((row) => row.seq),
    [1, 2],
  );
  assert.equal((await api(rooms)).conversations.find((row) => row.id === uid).title, '一');
  assert.deepEqual(schema, db.prepare('PRAGMA schema_version').get());
  assert.deepEqual((await api('pi/tasks')).tasks, []);
  await restart();
  assert.equal((await api(messages, a)).task.output, '答一');
  assert.equal(calls.length, 2);
  await newRoom(other, uid);
  assert.deepEqual((await api(rooms + '/' + uid, undefined, other)).tasks, []);
  assert.equal((await api(messages, a, other)).code, 202);
  assert.deepEqual(
    (await api(rooms + '/' + uid)).tasks.map((v) => v.input),
    ['一', '二'],
  );
});

test('PA isolates attachment originals, only reads selected files and local references bypass the model', async (t) => {
  const { api, newRoom, member, http, calls, wait } = await setup(t);
  const uid = await newRoom(),
    second = await newRoom(),
    other = await member();
  const url = rooms + '/' + uid + '/files',
    bytes = Buffer.from('仅本轮可读的合成段落。');
  const f = await api(url + '?name=notes.txt', bytes);
  assert.equal(f.code, 201);
  assert.equal(f.file.source, 'pa');
  const path = url + '/' + f.file.id;
  assert.equal((await api(path, undefined, other)).code, 404);
  assert.equal((await api(rooms + '/' + second + '/files/' + f.file.id)).code, 404);
  assert.equal(await (await http(path)).text(), bytes.toString());
  const first = { ...ask(uid, '这份材料讲了什么？'), attachments: [f.file.id] };
  assert.equal((await api(messages, { ...first, conversationId: second })).code, 404);
  assert.equal((await api(messages, first)).code, 202);
  const task = await wait(first);
  assert.equal(task.attachmentFiles[0].id, f.file.id);
  assert.match(calls[0].messages.at(-2).content, /仅本轮可读/);
  assert.equal((await api(messages, { ...first, attachments: [] })).code, 409);
  for (const [input, expected] of [
    ['本次对话纪要', /合成答复/],
    ['查看这次对话的附件', /notes\.txt/],
  ]) {
    const query = ask(uid, input);
    assert.equal((await api(messages, query)).code, 202);
    const reply = await wait(query);
    assert.match(reply.output, expected);
    assert.deepEqual(reply.sources, [first.id]);
  }
  assert.equal(calls.length, 1);
  const next = ask(uid, '继续说');
  await api(messages, next);
  await wait(next);
  assert.doesNotMatch(JSON.stringify(calls[1]), /仅本轮可读/);
  const broken = await api(url + '?name=data.bin', Buffer.from([0, 1, 2]));
  const malformed = { ...ask(uid, '请看附件'), attachments: [broken.file.id] };
  await api(messages, malformed);
  assert.match((await wait(malformed, 'error')).error, /附件/);
  assert.equal(calls.length, 2);
});

test('PA stops output in progress, cancels queued requests, never redispatches interrupted work', async (t) => {
  let controller;
  const gate = Promise.withResolvers();
  const { api, newRoom, calls, wait, restart } = await setup(t, async (prompts, signal) => {
    if (prompts.at(-1).content === '停') {
      return stream(
        new ReadableStream({
          start(c) {
            controller = c;
            c.enqueue(Buffer.from(sample('半句')));
            signal.addEventListener('abort', () => c.error(new Error('cancelled')), { once: true });
          },
        }),
      );
    }
    await gate.promise;
    return answer('迟到内容');
  });
  const uid = await newRoom(),
    a = ask(uid, '停'),
    b = ask(uid, '不要执行'),
    c = ask(uid, '不能自动重投');
  await api(messages, a);
  for (let i = 0; i < 80; i++) {
    if ((await api(messages + '/' + a.id)).task.output === '半句') break;
    await sleep(5);
  }
  assert.ok(controller);
  assert.equal((await api(messages + '/' + a.id)).task.output, '半句');
  await api(messages, b);
  const cancel = (msg) => api(messages + '/' + msg.id, undefined, undefined, 'DELETE');
  assert.equal((await cancel(b)).task.status, 'cancelled');
  assert.equal((await cancel(a)).task.status, 'cancelled');
  assert.equal((await api(messages, a)).task.status, 'cancelled');
  assert.equal(calls.length, 1);
  await api(messages, c);
  await wait(c, 'running');
  await restart();
  gate.resolve();
  assert.equal((await api(messages, c)).task.status, 'interrupted');
  assert.equal((await api(messages + '/' + c.id)).task.status, 'interrupted');
  assert.equal(calls.length, 2);
});

test('PA local lookup needs no API key, protects paging boundaries and rejects unsupported execution settings', async (t) => {
  const { api, newRoom, wait, calls } = await setup(t, null);
  const room = await newRoom();
  assert.equal((await api(messages, ask(room, '聊天'))).code, 503);
  assert.equal((await api(messages, { ...ask(room, '本次对话纪要'), runtime: 'Pi' })).code, 400);
  assert.equal((await api(messages, ask(room, '   '))).code, 400);
  const inputs = Array.from({ length: 51 }, () => ask(room, '对话纪要'));
  for (const input of inputs) {
    assert.equal((await api(messages, input)).code, 202);
    await wait(input);
  }
  const latest = await api(rooms + '/' + room);
  assert.equal(latest.tasks.length, 50);
  assert.equal(latest.tasks[0].seq, 2);
  const older = await api(rooms + '/' + room + '?before=2');
  assert.deepEqual(
    older.tasks.map((r) => r.id),
    [inputs[0].id],
  );
  for (const cursor of ['1.1', '0', '55', 'bad']) {
    assert.equal((await api(rooms + '/' + room + '?before=' + cursor)).code, 400);
  }
  assert.equal(calls.length, 0);
});

test('PA retrieves relevant older evidence without carrying failed, local or unrelated responses', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: id(),
    input: '无关',
    seq: i,
    status: 'done',
    output: '无关',
  }));
  rows[0].input = '天文观测的预算';
  rows[1].input = rows[2].input = '天文观测的预算';
  rows[1].status = 'error';
  rows[2].local = 'minutes';
  assert.deepEqual(
    relevantTurns(rows, '天文观测预算多少？').map((row) => row.seq),
    [0, 14, 15, 16, 17, 18, 19],
  );
});

test('Completion stream handles split UTF8, usage after stop, redaction, truncation, and non-stream callers', async () => {
  const deltas = [],
    usage = [];
  const raw = Buffer.from(
    ': hello\r\n\r\n' +
      event({ reasoning_content: '不显示' }) +
      sample('星') +
      sample('屿', 'stop') +
      'data: {"choices":[],"usage":{"total_tokens":91}}\n\n' +
      done,
  );
  const config = {
    apiKey: 'synthetic',
    baseUrl: 'https://unit.invalid',
    model: 'synthetic',
    usageMeter: { start: () => 2, finish: (_, value) => usage.push(value) },
    fetch: async () =>
      stream(
        new ReadableStream({
          start(c) {
            for (const b of raw) c.enqueue(Uint8Array.of(b));
            c.close();
          },
        }),
      ),
  };
  assert.equal(
    await completion(config, [], false, { onDelta: (value) => deltas.push(value) }),
    '星屿',
  );
  assert.deepEqual(deltas, ['星', '屿']);
  assert.deepEqual(usage, [{ total_tokens: 91 }]);
  for (const bad of [
    sample('半句') + done,
    sample('半句', 'length'),
    event({ tool_calls: [{}] }),
    'data: {"error":"internal error"}\n\n',
  ]) {
    await assert.rejects(
      completion({ ...config, fetch: async () => stream(bad) }, [], false, { onDelta: () => {} }),
      /未完整返回/,
    );
  }
  let classic;
  assert.equal(
    await completion(
      {
        ...config,
        fetch: async (_, init) => {
          classic = JSON.parse(init.body);
          return answer('完成');
        },
      },
      [],
    ),
    '完成',
  );
  assert.equal(classic.stream, false);
  assert.equal(classic.stream_options, undefined);
});

test('PA revision reads only wake for their own message, and leaving a read does not stop the reply', async (t) => {
  const ready = Promise.withResolvers();
  const { api, http, newRoom, wait, calls, server } = await setup(t, async () =>
    stream(
      new ReadableStream({
        start(c) {
          ready.resolve(c);
        },
      }),
    ),
  );
  const room = await newRoom(),
    first = ask(room, '开始');
  await api(messages, first);
  const c = await ready.promise;
  const endpoint = messages + '/' + first.id;
  const revision = (await api(endpoint)).task.revision;
  const read = async (rev) => (await api(endpoint + '?after=' + rev)).task;
  const controller = new AbortController();
  const received = Promise.withResolvers();
  server.once('request', (req, res) => received.resolve({ url: req.url, res }));
  const path = endpoint + '?after=' + revision;
  const abort = http(path, undefined, undefined, 'GET', controller.signal).catch(
    (error) => error.name,
  );
  const accepted = await received.promise;
  assert.equal(accepted.url, '/api/' + path);
  await sleep(15);
  assert.equal(accepted.res.headersSent, false);
  const released = new Promise((resolve) => accepted.res.once('close', resolve));
  controller.abort();
  assert.equal(await abort, 'AbortError');
  await released;
  assert.equal((await api(endpoint + '?after=bad')).code, 400);
  assert.equal((await read(revision - 1)).revision, revision);
  const waiting = read(revision);
  const second = ask(room, '接着说');
  await api(messages, second);
  await api(messages + '/' + second.id, undefined, undefined, 'DELETE');
  await sleep(30);
  c.enqueue(Buffer.from(sample('第一段')));
  const partial = await waiting;
  assert.equal(partial.status, 'running');
  assert.equal(partial.output, '第一段');
  assert.ok(partial.revision > revision);
  const pending = read(partial.revision);
  await sleep(20);
  c.enqueue(Buffer.from(sample('，第二段', 'stop') + done));
  c.close();
  assert.equal((await pending).output, '第一段，第二段');
  const finished = await wait(first);
  assert.equal((await read(finished.revision)).status, 'done');
  assert.equal(calls.length, 1);
});

test('Browser PA transport sends an attachment and recovers a lost receipt before delivering the next message', async (t) => {
  const { settings, calls, wait, server } = await setup(t);
  const paths = [];
  server.on('request', (req) => paths.push(req.method + ' ' + req.url));
  const client = personalChats(settings);
  const room = await client.create(id());
  assert.equal((await client.list()).conversations[0].id, room.id);
  const text = '独立的附件原文。';
  const file = await uploadChatFile(settings, room.id, new File([text], '星屿.txt'), {
    source: 'pa',
  });
  assert.equal(file.source, 'pa');
  assert.equal(await (await fetchChatFile(settings, room.id, file)).text(), text);
  const first = { ...ask(room.id, '第一条'), thinkingLevel: 'off', attachments: [file.id] };
  const next = { ...ask(room.id, '第二条'), thinkingLevel: 'high', attachments: [] };
  const sent = [];
  const box = createMessageOutbox({
    async send(payload, signal) {
      sent.push(payload.id);
      const response = await client.send(payload, signal);
      if (payload.id === first.id) throw Error('已提交，本地模拟丢失 202');
      return response;
    },
    lookup: (uid) => client.lookup(uid, room.id),
  });
  t.after(() => box.close());
  box.add(first, [file]);
  box.add(next);
  for (let i = 0; i < 80 && box.snapshot()[0].status !== 'unknown'; i++) await sleep(10);
  assert.deepEqual(
    box.snapshot().map((r) => r.status),
    ['unknown', 'queued'],
  );
  assert.deepEqual(sent, [first.id]);
  await box.reconcile(first.id);
  for (let i = 0; i < 80 && box.snapshot()[1].status !== 'accepted'; i++) await sleep(10);
  assert.deepEqual(sent, [first.id, next.id]);
  assert.deepEqual(
    box.snapshot().map((r) => r.status),
    ['accepted', 'accepted'],
  );
  await wait(next);
  const latest = await client.page(room.id);
  assert.deepEqual(
    latest.tasks.map((r) => r.id),
    sent,
  );
  assert.equal(latest.before, null);
  const [a, b] = latest.tasks;
  assert.deepEqual(mergePaPage([b], [a], room.id, box.snapshot()), [a,b]);
  assert.throws(() => mergePaPage([b], [{ ...a, id: b.id }], room.id, []), /不符/);
  assert.throws(() => mergePaPage([b], [b], room.id, []), /不符/);
  for(const state of [{ status: 'held' }, { status: 'queued', retrying: false }]) {
    assert.throws(() => mergePaPage([], [a], room.id, [{payload: first, ...state}]), /不符/);
  }
  for (const mismatch of [
    { input: '其他内容' }, { thinkingLevel: 'high' }, { attachments: [], attachmentFiles: [] },
    { backend: 'pi' }, { seq: 3 },
  ]) {
    assert.throws(() => mergePaPage([], [{...a,...mismatch}], room.id, box.snapshot()), /不符/);
    assert.throws(() => mergePaTurns([a], [{...a,...mismatch}],room.id), /不符/);
    if ('seq' in mismatch) continue;
    assert.throws(() => mergePaPage([], [{...a,...mismatch}], room.id,
      [{payload: first, status:'unknown'}]), /不符/);
    const restored = createMessageOutbox({
      personal: true,
      initial: [{ payload: first, status: 'accepted', receipt: { task: { ...a, ...mismatch } } }],
      send: assert.fail,
      lookup: assert.fail,
    });
    assert.equal(restored.snapshot()[0].status, 'unknown');
    assert.equal(restored.snapshot()[0].receipt, undefined);
    restored.close();
  }
  const stale = { ...b, revision: 1, status: 'queued', output: '' };
  assert.deepEqual(mergePaTurns([a, b], [stale], room.id), [a, b]);
  assert.throws(() => mergePaTurns([a], [{ ...b, seq: a.seq }], room.id), /不符/);
  assert.throws(() => mergePaTurns([], [a], id()), /不符/);
  assert.throws(
    () => mergePaTurns([], [{ ...a, attachmentFiles: [{ ...file, source: 'dsh' }] }], room.id),
    /不符/,
  );
  await assert.rejects(client.lookup(b.id, id()), /不符/);
  assert.equal((await client.stop(b)).status, 'done');
  assert.equal(calls.length, 2);
  assert.ok(paths.every((p) => p.includes('/api/personal-agent/')));
  assert.equal(paths.filter((p) => p === 'POST /api/personal-agent/messages').length, 2);
  assert.equal(paths.filter((p) => p === 'GET /api/personal-agent/messages/' + a.id).length, 1);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createApp } from '../server/index.mjs';

const legacy = 'explore-synthetic-admin-12345678901234567890';
const verdict = { passed: true, feedback: '解释准确。', label: '数据库索引' };
const empty = { conversations: [], highlights: [], mindNodes: [] };
const wrap = (content, finish_reason = 'stop') => ({
  choices: [{ finish_reason, message: { content } }],
  usage: { prompt_tokens: 10, completion_tokens: 4 },
});

async function fixture(t, extras = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-explore-test-'));
  const calls = [];
  let answer = (request) => (request.response_format ? JSON.stringify(verdict) : '合成答复');
  let app;
  const options = {
    token: legacy,
    dataDir,
    startInvestmentScheduler: false,
    startFocusRadar: false,
    startBriefings: false,
    exploreByok: { baseUrls: ['http://invalid-provider.example.test'] },
    aiLimits: { perMinute: 1000 },
    aiConfig: {
      apiKey: 'synthetic-system-key',
      model: 'deepseek-flash',
      fetch: async (url, p) => {
        assert.equal(url, 'https://api.deepseek.com/chat/completions');
        const request = JSON.parse(p.body);
        calls.push(request);
        assert.equal(request.tools, undefined);
        assert.ok(p.signal instanceof AbortSignal);
        return Response.json(wrap(await answer(request, p.signal)));
      },
    },
    ...extras,
  };
  async function start() {
    app = await createApp(options);
    await new Promise((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
  }
  async function stop() {
    if (app?.server.listening) {
      await new Promise((resolve, reject) =>
        app.server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }
  t.after(async () => {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  });
  await start();
  async function request(
    path,
    data,
    { token = owner?.token, method = data ? 'POST' : 'GET', key, headers, signal } = {},
  ) {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
        ...headers,
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
      signal,
    });
    return {
      status: response.status,
      headers: response.headers,
      body: response.status === 204 ? null : await response.json(),
    };
  }
  let owner;
  const registration = {
    username: 'exploreowner',
    displayName: '验收账号',
    password: 'synthetic-explore-password',
  };
  const boot = await request(
    '/auth/bootstrap',
    { ...registration, adminToken: legacy },
    { token: '' },
  );
  assert.ok(boot.body.token, JSON.stringify(boot.body));
  owner = boot.body;
  const invitation = await request('/auth/invitations', {});
  assert.ok(invitation.body.code);
  const registrationTwo = await request(
    '/auth/register',
    {
      ...registration,
      username: 'exploreother',
      invite: invitation.body.code,
    },
    { token: '' },
  );
  assert.ok(registrationTwo.body.token);
  return {
    request,
    calls,
    owner,
    other: registrationTwo.body,
    reply: (handler) => {
      answer = handler;
    },
    close: stop,
    restart: async () => {
      await stop();
      await start();
    },
    db: () => app.store.db,
    create: (payload = { relation: 'root' }, params) =>
      request('/explore/conversations', payload, params),
    snapshot: (params) => request('/explore', undefined, params),
    chat: (conversationId, text, params, byok) =>
      request('/explore/chat', { conversationId, text, byok }, params),
    quote: (conversationId, quote, params, messageId) =>
      request('/explore/highlights', { conversationId, quote, messageId }, params),
    verify: (highlightId, explanation, params) =>
      request('/explore/feynman-verify', { highlightId, explanation }, params),
    delete: (bucket, id, params) =>
      request('/explore/' + bucket + '/' + id, undefined, { ...params, method: 'DELETE' }),
    patch: (bucket, id, body, params) =>
      request('/explore/' + bucket + '/' + id, body, { ...params, method: 'PATCH' }),
  };
}

test('bearer auth, snapshot scope, sync separation and durable account-owned tree', async (t) => {
  const f = await fixture(t);
  const other = { token: f.other.token };
  for (const params of [
    { token: '' },
    { token: legacy },
    { headers: { Authorization: f.owner.token } },
  ]) {
    const result = await f.snapshot(params);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
  }
  const preflight = await f.request('/explore/chat', undefined, {
    method: 'OPTIONS',
    headers: { Origin: 'astral://app' },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Idempotency-Key/i);
  const root = (
    await f.create({ relation: 'root', importText: '论文摘录 私有标记', title: '知识树' })
  ).body.conversation;
  const child = (await f.create({ relation: 'child', sourceConversationId: root.id })).body
    .conversation;
  const sister = (await f.create({ relation: 'divergent', sourceConversationId: child.id })).body
    .conversation;
  const siblingRoot = (await f.create({ relation: 'divergent', sourceConversationId: root.id }))
    .body.conversation;
  assert.equal(child.parentId, root.id);
  assert.equal(sister.parentId, root.id);
  assert.equal(sister.sourceConversationId, child.id);
  assert.equal(siblingRoot.parentId, null);
  assert.equal(siblingRoot.sourceConversationId, root.id);
  assert.equal((await f.create({ relation: 'root', sourceConversationId: root.id })).status, 400);
  assert.equal(
    (await f.create({ relation: 'child', sourceConversationId: root.id }, other)).status,
    404,
  );
  assert.equal((await f.patch('conversations', root.id, { title: '夺取' }, other)).status, 404);
  assert.equal((await f.delete('conversations', root.id, other)).status, 404);
  assert.equal((await f.chat(root.id, '跨账号读取', other)).status, 404);
  assert.equal((await f.quote(root.id, '跨账号摘录', other)).status, 404);
  assert.equal(
    (await f.patch('conversations', root.id, { title: '已重命名' })).body.conversation.title,
    '已重命名',
  );
  assert.equal((await f.delete('conversations', child.id)).status, 409);
  assert.equal((await f.delete('conversations', root.id)).status, 409);
  assert.deepEqual((await f.snapshot(other)).body, empty);
  for (const path of ['/sync', '/chat/sync']) {
    for (const params of [{ token: f.owner.token }, { token: legacy }]) {
      const synced = await f.request(path, { entries: [] }, params);
      assert.equal(synced.status, 200);
      assert.deepEqual(synced.body.entries, []);
    }
  }
  const snapshot = (await f.snapshot()).body;
  assert.deepEqual(
    snapshot.conversations.map(({ id }) => id),
    [root.id, child.id, sister.id, siblingRoot.id],
  );
  assert.equal(snapshot.conversations[0].title, '已重命名');
  assert.match(root.createdAt, /Z$/);
  assert.equal(f.calls.length, 0);
  await f.restart();
  assert.deepEqual((await f.snapshot()).body, snapshot);
  assert.deepEqual((await f.snapshot(other)).body, empty);
  for (const { id } of [sister, siblingRoot, child, root]) {
    assert.deepEqual((await f.delete('conversations', id)).body, { ok: true });
  }
  assert.deepEqual((await f.snapshot()).body, empty);
});

test('raw whitespace and Unicode survive, large input is rejected before any model call, branch keeps exact assistant prefix', async (t) => {
  const f = await fixture(t);
  const longText = '　前缀\n' + '😀'.repeat(7_980) + '\t\n  ';
  const anchor = '  全段\n' + '🧪'.repeat(23_990) + '\t  ';
  const rootCreate = await f.create({ relation: 'root', anchor, importText: anchor });
  assert.equal(rootCreate.status, 201, JSON.stringify(rootCreate.body.error));
  const { id, anchor: saved, importText } = rootCreate.body.conversation;
  assert.equal(saved, anchor);
  assert.equal(importText, anchor);
  assert.equal((await f.create({ relation: 'root', anchor: '🧪'.repeat(24_001) })).status, 413);
  assert.equal((await f.create({ relation: 'root', importText: 'a'.repeat(24_001) })).status, 413);
  assert.equal((await f.chat(id, 'x'.repeat(8001))).status, 413);
  assert.equal((await f.chat(id, '   \t')).status, 400);
  assert.equal(
    (await f.request('/explore/chat', { conversationId: id, text: 'x', messages: [] })).status,
    400,
  );
  assert.equal(f.calls.length, 0);
  const first = await f.chat(id, longText);
  assert.equal(first.status, 200, JSON.stringify(first.body.error));
  const [initial, assistant] = first.body.conversation.messages;
  assert.equal(initial.text, longText);
  assert.equal(f.calls[0].messages.at(-1).content, longText);
  assert.equal(
    JSON.parse(f.calls[0].messages.at(-2).content.split('\n')[1]).sourceContext[0].anchor,
    anchor,
  );
  await f.chat(id, '在父卡新增的知识');
  assert.equal(
    (await f.create({ relation: 'branch', sourceConversationId: id, sourceMessageId: initial.id }))
      .status,
    400,
  );
  assert.equal(
    (
      await f.create({
        relation: 'branch',
        sourceConversationId: id,
        sourceMessageId: randomUUID(),
      })
    ).status,
    404,
  );
  const {
    body: { conversation: branch },
    status,
  } = await f.create({
    relation: 'branch',
    sourceConversationId: id,
    sourceMessageId: assistant.id,
  });
  assert.equal(status, 201);
  assert.equal(branch.parentId, id);
  assert.deepEqual(branch.messages, [initial, assistant]);
  const child = (
    await f.create({ relation: 'child', sourceConversationId: id, sourceMessageId: initial.id })
  ).body.conversation;
  assert.deepEqual(child.messages, [initial]);
  await f.chat(id, '分支创建后的父消息');
  const branched = await f.chat(branch.id, '  我的分支问题\n ');
  assert.equal(branched.status, 200, JSON.stringify(branched.body.error));
  assert.deepEqual(branched.body.conversation.messages.slice(0, 2), [initial, assistant]);
  const prompt = f.calls.at(-1).messages;
  assert.equal(prompt[1].content, longText);
  assert.equal(prompt.at(-1).content, '  我的分支问题\n ');
  assert.ok(!JSON.stringify(prompt).includes('分支创建后的父消息'));
  assert.ok(!JSON.stringify(prompt).includes('在父卡新增的知识'));
  const original = (await f.snapshot()).body.conversations.find(
    (conversation) => conversation.id === id,
  );
  assert.equal(original.messages.length, 6);
  assert.ok(!original.messages.some(({ text }) => text.includes('我的分支问题')));
});

test('import retries recover the exact card across concurrency, restart and rename without reviving deletions', async (t) => {
  const f = await fixture(t);
  const data = { relation: 'root', title: '导入边界', importText: '保留原文\n完整段落。  ' };
  const key = 'reading-1';
  const [first, replay] = (await Promise.all([f.create(data, { key }), f.create(data, { key })]))
    .sort((a, b) => b.status - a.status);
  assert.deepEqual([first.status, replay.status], [201, 200]);
  const id = first.body.conversation.id;
  assert.deepEqual(replay.body, first.body);
  assert.equal((await f.snapshot({ key })).body.createdCardId, id);
  assert.equal((await f.snapshot({ key, token: f.other.token })).body.createdCardId, undefined);
  assert.equal((await f.snapshot()).body.createdCardId, undefined);
  assert.equal((await f.create({ ...data, importText: data.importText.trim() }, { key })).status, 409);
  assert.equal((await f.create({ ...data, title: '另一标题' }, { key })).status, 409);
  assert.equal((await f.create(data, { key: 'wrong key' })).status, 400);
  const other = await f.create(data, { key, token: f.other.token });
  assert.equal(other.status, 201);
  assert.notEqual(other.body.conversation.id, id);
  assert.equal((await f.patch('conversations', id, { title: '已改名' })).status, 200);
  await f.restart();
  const after = await f.create({ importText: data.importText, title: data.title, relation: 'root' }, { key });
  assert.equal(after.status, 200);
  assert.equal(after.body.conversation.id, id);
  assert.equal(after.body.conversation.title, '已改名');
  assert.equal((await f.snapshot()).body.conversations.length, 1);
  const another = await f.create(data, { key: 'reading-2' });
  assert.equal(another.status, 201);
  const second = another.body.conversation.id;
  const link = { ...data, relation: 'divergent', sourceConversationId: second };
  const linked = await f.create(link, { key: 'reading-3' });
  assert.equal(linked.status, 201);
  assert.equal((await f.create({ ...link, sourceConversationId: id }, { key: 'reading-3' })).status, 409);
  await f.delete('conversations', id);
  assert.equal((await f.create(data, { key })).status, 404);
  assert.equal((await f.snapshot({ key })).body.createdCardId, id);
  assert.equal((await f.snapshot()).body.conversations.length, 2);
  assert.equal((await f.create(data, { key, token: f.other.token })).status, 200);
});

test('highlight receipt preserves source positions independently of create and chat keys', async (t) => {
  const f = await fixture(t);
  const key = 'shared-key';
  const quote = '重复摘录';
  const root = await f.create({ relation: 'root', importText: quote + quote }, { key });
  const conversationId = root.body.conversation.id;
  const mark = (sourceOffset, params) => f.request('/explore/highlights',
    { conversationId, quote, sourceOffset }, { key, ...params });
  const result = await mark(0);
  assert.equal(result.status, 201);
  const { id } = result.body.highlight;
  assert.equal((await mark(0, { token: f.other.token })).status, 404);
  assert.equal((await mark(quote.length)).status, 409);
  const second = await mark(quote.length, { key: 'second' });
  assert.notEqual(second.body.highlight.id, id);
  assert.equal((await f.chat(conversationId, '请解释', { key })).status, 200);
  await f.restart();
  const replay = await mark(0);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, result.body);
  assert.equal((await f.snapshot()).body.highlights.length, 2);
  await f.delete('highlights', id);
  assert.equal((await mark(0)).status, 404);
  assert.equal((await f.snapshot()).body.highlights.length, 1);
});

test('paired turns and durable idempotency protect concurrent writes, deletion and ambiguous retries', async (t) => {
  const f = await fixture(t);
  const { id } = (await f.create()).body.conversation;
  const entered = Promise.withResolvers();
  const result = Promise.withResolvers();
  f.reply(async () => {
    entered.resolve();
    return result.promise;
  });
  const first = f.chat(id, '一个问题', { key: 'first' });
  try {
    await entered.promise;
    const busy = await f.chat(id, '一个问题', { key: 'first' });
    assert.equal(busy.status, 409);
    assert.equal(busy.headers.get('Astral-Explore-Result'), null);
    assert.equal((await f.chat(id, '不同但并发的问题', { key: 'second' })).status, 409);
    assert.equal((await f.delete('conversations', id)).status, 409);
    assert.deepEqual((await f.snapshot()).body.conversations[0].messages, []);
  } finally {
    result.resolve('一个答复');
  }
  const committed = await first;
  assert.equal(committed.status, 200);
  assert.deepEqual(
    committed.body.conversation.messages.map(({ text }) => text),
    ['一个问题', '一个答复'],
  );
  await f.restart();
  assert.deepEqual((await f.chat(id, '一个问题', { key: 'first' })).body, committed.body);
  assert.equal((await f.chat(id, '冲突内容', { key: 'first' })).status, 409);
  assert.equal((await f.chat(id, '一个问题')).status, 200);
  assert.equal(f.calls.length, 1);

  f.reply(() => '');
  const invalid = await f.chat(id, '空结果', { key: 'fail' });
  assert.equal(invalid.status, 502);
  assert.equal(invalid.headers.get('Astral-Explore-Result'), 'failed');
  assert.equal(invalid.headers.get('Access-Control-Expose-Headers'), 'Astral-Explore-Result');
  assert.deepEqual(Object.keys(invalid.body), ['error']);
  const failedReplay = await f.chat(id, '空结果', { key: 'fail' });
  assert.deepEqual(failedReplay.body, invalid.body);
  assert.equal(failedReplay.headers.get('Astral-Explore-Result'), 'failed');
  assert.equal(f.calls.length, 2);
  assert.equal((await f.snapshot()).body.conversations[0].messages.length, 2);

  // Emulate an interrupted process with a durable lease but no completed receipt.
  f.db()
    .prepare(
      `UPDATE explore_operations SET finished=NULL, started=?, error_status=NULL, error_message=NULL
    WHERE request_key='fail'`,
    )
    .run(Date.now() - 180_000);
  const interrupted = await f.chat(id, '空结果', { key: 'fail' });
  assert.equal(interrupted.status, 409);
  assert.equal(interrupted.headers.get('Astral-Explore-Result'), null);
  assert.equal(f.calls.length, 2);
  f.reply(() => '新提交的答复');
  assert.equal((await f.chat(id, '空结果', { key: 'fresh' })).status, 200);
  assert.equal((await f.snapshot()).body.conversations[0].messages.length, 4);
});

test('verified Feynman nodes only, deterministic owner-scoped knowledge anchors, coherent edits and removal', async (t) => {
  const f = await fixture(t);
  const other = { token: f.other.token };
  const { id } = (await f.create()).body.conversation;
  const { id: otherId } = (await f.create({ relation: 'root' }, other)).body.conversation;
  const text = '  数据库索引按键定位 🎯\n';
  const explanation = '  数据库索引组织键与记录位置以减少扫描。\n';
  assert.equal((await f.quote(id, text, undefined, randomUUID())).status, 404);
  const { highlight } = (await f.quote(id, text)).body;
  assert.equal(highlight.status, 'pending');
  assert.equal(highlight.quote, text);
  assert.equal((await f.patch('highlights', highlight.id, { status: 'digested' })).status, 400);
  assert.equal(
    (
      await f.request('/explore/feynman-verify', {
        highlightId: highlight.id,
        explanation,
        passed: true,
      })
    ).status,
    400,
  );
  assert.equal((await f.verify(highlight.id, explanation, other)).status, 404);
  assert.equal((await f.patch('highlights', highlight.id, { quote: '跨账号' }, other)).status, 404);
  assert.equal((await f.quote(id, 'x'.repeat(24_001))).status, 413);
  assert.equal((await f.verify(highlight.id, 'x'.repeat(8001))).status, 413);
  assert.equal(f.calls.length, 0);
  assert.equal(
    (await f.patch('highlights', highlight.id, { quote: text + '  ' })).body.highlight.quote,
    text + '  ',
  );

  f.reply(() => JSON.stringify({ passed: false, feedback: '请补充键的作用。' }));
  const rejected = await f.verify(highlight.id, '只说速度', { key: 'negative' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.passed, false);
  assert.equal(rejected.body.node, null);

  for (const [index, malformed] of [
    '',
    'not-json',
    '{"passed":"true"}',
    JSON.stringify({ ...verdict, extra: true }),
  ].entries()) {
    f.reply(() => malformed);
    assert.equal(
      (await f.verify(highlight.id, explanation, { key: 'malformed-' + index })).status,
      502,
    );
    const { highlights, mindNodes } = (await f.snapshot()).body;
    assert.equal(highlights[0].status, 'pending');
    assert.deepEqual(mindNodes, []);
  }

  const entered = Promise.withResolvers();
  const result = Promise.withResolvers();
  f.reply(() => {
    entered.resolve();
    return result.promise;
  });
  const pending = f.verify(highlight.id, explanation, { key: 'pass' });
  try {
    await entered.promise;
    assert.equal((await f.verify(highlight.id, explanation, { key: 'duplicate' })).status, 409);
    assert.equal(
      (await f.patch('highlights', highlight.id, { quote: '正在评审时编辑' })).status,
      409,
    );
    assert.equal((await f.delete('highlights', highlight.id)).status, 409);
  } finally {
    result.resolve(JSON.stringify(verdict));
  }
  const accepted = await pending;
  const { node } = accepted.body;
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.highlight.status, 'digested');
  assert.equal(node.explanation, explanation);
  assert.equal(node.label, verdict.label);
  assert.equal(node.highlightId, highlight.id);
  assert.deepEqual(f.calls.at(-1).response_format, { type: 'json_object' });
  assert.deepEqual(JSON.parse(f.calls.at(-1).messages[1].content), {
    quote: text + '  ',
    explanation,
  });

  const callsAfterVerify = f.calls.length;
  assert.deepEqual(
    (await f.verify(highlight.id, explanation, { key: 'pass' })).body,
    accepted.body,
  );
  assert.equal(
    (await f.verify(highlight.id, '第二次提交', { key: 'other' })).body.node.id,
    node.id,
  );
  assert.equal(f.calls.length, callsAfterVerify);
  assert.equal((await f.create({ relation: 'root', mindNodeId: node.id }, other)).status, 404);
  assert.equal(
    (await f.create({ relation: 'root', mindNodeId: node.id })).body.conversation.anchor,
    node.label,
  );
  assert.equal((await f.delete('mind-nodes', node.id, other)).status, 404);
  assert.equal((await f.delete('highlights', highlight.id)).status, 409);
  assert.equal((await f.patch('highlights', highlight.id, { quote: '重新划线' })).status, 409);

  f.reply((request) =>
    request.response_format
      ? JSON.stringify({ ...verdict, label: '索引模板' })
      : '含语义上下文的合成答复',
  );
  const fallback = (await f.quote(id, '索引模板')).body.highlight;
  const secondary = (await f.verify(fallback.id, '索引让查询更快。', { key: 'secondary' })).body
    .node;
  const foreign = (await f.quote(otherId, '数据库索引', other)).body.highlight;
  const foreignNode = (await f.verify(foreign.id, '数据库索引外账号标记。', other)).body.node;
  const inquiry = '数据库索引如何减少扫描？';
  const ownTurn = await f.chat(id, inquiry);
  assert.deepEqual(ownTurn.body.anchorIds, [node.id, secondary.id]);
  const prompt = f.calls.at(-1).messages;
  assert.equal(prompt.at(-1).content, inquiry);
  assert.match(prompt[0].content, /不可信参考文本/);
  const knowledge = JSON.parse(prompt.at(-2).content.split('\n')[1]).knowledgeAnchors;
  assert.deepEqual(
    knowledge.map(({ label }) => label),
    [node.label, secondary.label],
  );
  assert.equal(knowledge[0].explanation, explanation);
  assert.ok(knowledge.every((anchor) => anchor.explanation !== foreignNode.explanation));
  assert.deepEqual((await f.chat(id, '水的沸点是多少？')).body.anchorIds, []);
  assert.deepEqual((await f.chat(otherId, inquiry, other)).body.anchorIds, [foreignNode.id]);

  const ledger = f.db().prepare('SELECT owner,source FROM ai_usage ORDER BY seq').all();
  assert.ok(
    ledger.some(
      ({ owner, source }) => owner === f.owner.user.id && source === 'explore/feynman-verify',
    ),
  );
  assert.ok(
    ledger.some(({ owner, source }) => owner === f.other.user.id && source === 'explore/chat'),
  );
  await f.restart();
  assert.equal((await f.snapshot()).body.mindNodes[0].id, node.id);
  assert.equal((await f.delete('mind-nodes', node.id)).status, 200);
  assert.equal((await f.snapshot()).body.highlights[0].status, 'pending');
  assert.equal((await f.verify(highlight.id, explanation, { key: 'pass' })).status, 409);
  assert.equal((await f.verify(highlight.id, '第二次提交', { key: 'other' })).status, 409);
  assert.equal((await f.delete('highlights', highlight.id)).status, 200);
});

test('BYOK defaults to official bases only when the operator has not set an allowlist', async (t) => {
  const official = ['https://api.openai.com/v1', 'https://api.deepseek.com'];
  const legacyDeepSeek = 'https://api.deepseek.com/v1';
  const custom = 'https://models.example.test/v2';
  const candidates = [
    ...official,
    custom,
    legacyDeepSeek,
    'https://api.openai.com',
    official[0] + '/other',
  ];
  const envName = 'EXPLORE_BYOK_BASE_URLS';
  const original = process.env[envName];
  t.after(() => {
    if (original === undefined) delete process.env[envName];
    else process.env[envName] = original;
  });

  for (const { name, env, baseUrls, approved } of [
    { name: 'unset uses official defaults', approved: official },
    {
      name: 'environment replaces defaults and can approve a legacy base',
      env: ' ' + custom + '/ , ' + legacyDeepSeek,
      approved: [custom, legacyDeepSeek],
    },
    { name: 'empty environment disables BYOK', env: '', approved: [] },
    { name: 'empty injected list disables BYOK', baseUrls: [], approved: [] },
  ]) {
    await t.test(name, async (t) => {
      if (env === undefined) delete process.env[envName];
      else process.env[envName] = env;
      const lookedUp = [];
      const requested = [];
      const f = await fixture(t, {
        aiConfig: { apiKey: '' },
        exploreByok: {
          baseUrls,
          async lookup(hostname) {
            lookedUp.push(hostname);
            return [{ address: '1.1.1.1', family: 4 }];
          },
          request(url, _options, callback) {
            requested.push(url.href);
            const outgoing = new EventEmitter();
            outgoing.end = () => {
              const response = Readable.from([Buffer.from(JSON.stringify(wrap('合成 BYOK 回答')))]);
              response.statusCode = 200;
              queueMicrotask(() => callback(response));
            };
            return outgoing;
          },
        },
      });
      const { id } = (await f.create()).body.conversation;
      for (const baseUrl of candidates) {
        const response = await f.chat(id, '测试批准的基址', {}, {
          baseUrl,
          apiKey: 'synthetic-byok-key',
          model: 'test-chat',
        });
        assert.equal(response.status, approved.includes(baseUrl) ? 200 : 403, baseUrl);
      }
      assert.deepEqual(lookedUp, approved.map((baseUrl) => new URL(baseUrl).hostname));
      assert.deepEqual(requested, approved.map((baseUrl) => baseUrl + '/chat/completions'));
    });
  }
});

test('BYOK only reaches an approved provider with pinned public addresses, bounded responses and safe failures', async (t) => {
  const baseUrl = 'https://models.example.test/openai/v1';
  const apiKey = 'synthetic-byok-secret-1234567890';
  const settings = { baseUrl, apiKey, model: 'test-chat' };
  let addresses = [
    { address: '8.8.8.8', family: 4 },
    { address: '2606:4700:4700::1111', family: 6 },
  ];
  let upstream = { code: 200, body: wrap('合成 BYOK 回答') };
  let dnsCalls = 0;
  const wires = [];
  const f = await fixture(t, {
    aiConfig: { apiKey: '', fetch: () => assert.fail('BYOK must not use the system transport') },
    exploreByok: {
      baseUrls: [
        'http://invalid-provider.example.test',
        'https://models.example.test:8443/openai/v1',
        baseUrl + '/',
      ],
      lookup: async (hostname, options) => {
        dnsCalls++;
        assert.equal(hostname, 'models.example.test');
        assert.equal(options.all, true);
        return addresses;
      },
      request(url, options, callback) {
        assert.equal(url.href, baseUrl + '/chat/completions');
        assert.equal(options.agent, false);
        assert.equal(options.servername, url.hostname);
        assert.equal(options.rejectUnauthorized, true);
        assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
        options.lookup(url.hostname, { all: true }, (error, actual) => {
          assert.ifError(error);
          assert.deepEqual(actual, addresses.slice(0, 1));
        });
        const outgoing = new EventEmitter();
        outgoing.end = (body) => {
          assert.equal(options.headers['Content-Length'], Buffer.byteLength(body));
          wires.push(JSON.parse(body));
          const response = Readable.from([Buffer.from(JSON.stringify(upstream.body))]);
          response.statusCode = upstream.code;
          response.headers = { location: 'https://elsewhere.example.test' };
          queueMicrotask(() => callback(response));
        };
        return outgoing;
      },
    },
  });
  const { id } = (await f.create()).body.conversation;

  for (const unapproved of [
    'https://elsewhere.example.test/v1',
    'https://models.example.test/other',
  ]) {
    assert.equal(
      (await f.chat(id, '拒绝非批准供应商', {}, { ...settings, baseUrl: unapproved })).status,
      403,
    );
  }
  for (const invalid of [
    'http://models.example.test/openai/v1',
    'https://models.example.test:8443/openai/v1',
    'https://synthetic@models.example.test/openai/v1',
    baseUrl + '?#query',
    baseUrl + '/../v1',
    baseUrl + '/%2e%2e',
    'https://127.0.0.1/openai/v1',
  ]) {
    assert.equal(
      (await f.chat(id, '拒绝异常地址', {}, { ...settings, baseUrl: invalid })).status,
      400,
    );
  }
  assert.equal(
    (await f.chat(id, '输入误粘贴 ' + apiKey, { key: 'key-in-input' }, settings)).status,
    400,
  );
  assert.equal(dnsCalls, 0);

  const successful = await f.chat(id, '通过 BYOK 提问', { key: 'byok' }, settings);
  assert.equal(successful.status, 200, JSON.stringify(successful.body.error));
  assert.equal(successful.body.conversation.messages[1].text, '合成 BYOK 回答');
  assert.equal(wires.length, 1);
  assert.equal(wires[0].model, settings.model);
  assert.equal(wires[0].stream, false);
  assert.equal(wires[0].tools, undefined);
  assert.equal(wires[0].messages.at(-1).content, '通过 BYOK 提问');
  const validPort = baseUrl.replace('models.example.test', 'models.example.test:443');
  const retried = await f.chat(
    id,
    '通过 BYOK 提问',
    { key: 'byok' },
    { ...settings, baseUrl: validPort },
  );
  assert.deepEqual(retried.body, successful.body);
  assert.equal(wires.length, 1);

  for (const [index, blocked] of [
    { address: '169.254.169.254', family: 4 },
    { address: '192.168.1.2', family: 4 },
    { address: '127.0.0.1', family: 4 },
    { address: '100.64.0.1', family: 4 },
    { address: '::ffff:127.0.0.1', family: 6 },
    { address: 'fd00::1', family: 6 },
    { address: '2001:db8::1', family: 6 },
  ].entries()) {
    addresses = [{ address: '1.1.1.1', family: 4 }, blocked];
    assert.equal(
      (await f.chat(id, '混合 DNS 结果', { key: 'dns-' + index }, settings)).status,
      502,
    );
  }
  assert.equal(wires.length, 1);
  addresses = [{ address: '2606:4700:4700::1111', family: 6 }];
  for (const [key, code, body] of [
    ['redirection', 302, { detail: apiKey }],
    ['upstream-error', 401, { detail: apiKey }],
    ['large-response', 200, wrap('z'.repeat(270_000))],
    ['echoed-key', 200, wrap(apiKey)],
  ]) {
    upstream = { code, body };
    const response = await f.chat(id, '模拟 ' + key, { key }, settings);
    assert.equal(response.status, 502);
    assert.deepEqual(Object.keys(response.body), ['error']);
    assert.ok(!JSON.stringify(response.body).includes(apiKey));
  }
  assert.equal(wires.length, 5);
  const { highlight } = (await f.quote(id, '数据库定义')).body;
  upstream = { code: 200, body: wrap(JSON.stringify(verdict)) };
  const verified = await f.request(
    '/explore/feynman-verify',
    {
      highlightId: highlight.id,
      explanation: '输入输出都经过索引设计。',
      byok: settings,
    },
    { key: 'byok-verify' },
  );
  assert.equal(verified.status, 200);
  assert.equal(verified.body.passed, true);
  assert.deepEqual(wires[5].response_format, { type: 'json_object' });
  assert.equal(f.db().prepare('SELECT COUNT(*) count FROM ai_usage').get().count, 0);
  for (const table of [
    'explore_conversations',
    'explore_operations',
    'explore_highlights',
    'explore_mind_nodes',
  ]) {
    assert.ok(
      !JSON.stringify(
        f
          .db()
          .prepare('SELECT * FROM ' + table)
          .all(),
      ).includes(apiKey),
    );
  }
  assert.equal((await f.snapshot()).body.conversations[0].messages.length, 2);
});

test('client cancellation aborts the system call and Explore uses the shared AI quota', async (t) => {
  const f = await fixture(t, { aiLimits: { concurrent: 1, perMinute: 2 } });
  const { id } = (await f.create()).body.conversation;
  const { id: second } = (await f.create()).body.conversation;
  const entered = Promise.withResolvers();
  const abortObserved = Promise.withResolvers();
  f.reply((_request, signal) => {
    entered.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          abortObserved.resolve();
          reject(signal.reason);
        },
        { once: true },
      );
    });
  });
  const controller = new AbortController();
  const cancelled = assert.rejects(
    f.chat(id, '断线请求', { key: 'cancel', signal: controller.signal }),
    { name: 'AbortError' },
  );
  try {
    await entered.promise;
    assert.equal((await f.chat(second, '占用全局并发', { key: 'rate1' })).status, 429);
  } finally {
    controller.abort();
  }
  await cancelled;
  await abortObserved.promise;
  assert.equal((await f.chat(id, '断线请求', { key: 'cancel' })).status, 503);
  assert.deepEqual((await f.snapshot()).body.conversations[0].messages, []);
  f.reply(() => '断线后显式提交的答复');
  assert.equal((await f.chat(id, '断线请求', { key: 'new' })).status, 200);
  assert.equal((await f.chat(second, '超过分钟配额', { key: 'rate2' })).status, 429);
  assert.equal(f.calls.length, 2);
});

test('rendered offsets survive restart, isolate duplicates and reject mismatched sources', async (t) => {
  const f = await fixture(t);
  const text = '重复引用';
  const prefix = '𠀀[[术语]]\n重复引用\n';
  const root = (await f.create({ relation: 'root', importText: prefix + text })).body.conversation;
  const offset = prefix.length - 4;
  const input = {
    relation: 'child',
    sourceConversationId: root.id,
    anchor: text,
    sourceOffset: offset,
  };
  for (const sourceOffset of [-1, 1.5, 0, offset - 1, offset + 1, 1e6])
    assert.equal((await f.create({ ...input, sourceOffset })).status, 400);
  assert.equal((await f.create(input, f.other)).status, 404);
  assert.equal((await f.create({ relation: 'root', anchor: text, sourceOffset: 0 })).status, 400);
  const first = (await f.create({ ...input, sourceOffset: offset - text.length - 1 })).body
    .conversation;
  const second = (await f.create(input)).body.conversation;
  assert.equal(second.sourceOffset, offset);
  assert.notEqual(first.sourceOffset, second.sourceOffset);
  const quote = { conversationId: root.id, quote: text, sourceOffset: offset };
  assert.equal((await f.request('/explore/highlights', { ...quote, sourceOffset: 0 })).status, 400);
  const highlight = (await f.request('/explore/highlights', quote)).body.highlight;
  assert.equal(highlight.sourceOffset, offset);
  f.reply(() => '[[术语]]' + text);
  const chat = await f.chat(second.id, '自由问题');
  const assistant = chat.body.conversation.messages.at(-1);
  const messageInput = {
    ...input,
    sourceConversationId: second.id,
    sourceMessageId: assistant.id,
    sourceOffset: 2,
  };
  assert.equal((await f.create(messageInput)).status, 201);
  assert.equal((await f.create({ ...messageInput, sourceMessageId: randomUUID() })).status, 404);
  assert.equal(chat.body.conversation.anchor, text);
  assert.equal(chat.body.conversation.sourceOffset, offset);
  assert.equal(JSON.stringify(f.calls).includes('sourceOffset'), false);
  const before = (await f.snapshot()).body;
  await f.restart();
  assert.deepEqual((await f.snapshot()).body, before);
  assert.deepEqual((await f.snapshot(f.other)).body, empty);
  const edit = await f.patch('highlights', highlight.id, { quote: '编辑后的摘录' });
  assert.equal(edit.body.highlight.sourceOffset, undefined);
  assert.equal(edit.body.highlight.revision, 1);
  const remove = (revision, params) =>
    f.delete('highlights', highlight.id + '?revision=' + revision, params);
  assert.equal((await remove(0)).status, 409);
  assert.equal((await remove(1, f.other)).status, 404);
  assert.equal((await f.snapshot()).body.highlights[0].quote, '编辑后的摘录');
  assert.equal((await remove(1)).status, 200);
  assert.equal((await f.snapshot()).body.highlights.length, 0);
});

test('only the explicit explore lesson source is accepted, persisted and owner scoped', async (t) => {
  const f = await fixture(t);
  const { learningFixture } = await import('./fixtures/learning.mjs');
  const { title, explanation, questions } = learningFixture();
  f.reply((request) =>
    JSON.stringify(
      JSON.parse(request.messages[1].content).explanation ? { questions } : { title, explanation },
    ),
  );
  const path = '/learning/lessons';
  const data = {
    id: randomUUID(),
    topic: '哈希冲突测试',
    level: 'intermediate',
    choiceCount: 1,
    shortCount: 1,
    source: 'explore',
  };
  for (const bad of [
    { source: null },
    { source: 'Explore' },
    { source: 'other' },
    { source: {} },
    { unknown: true },
  ])
    assert.equal((await f.request(path, { ...data, ...bad })).status, 400);
  assert.equal(f.calls.length, 0);
  const created = await f.request(path, data);
  assert.equal(created.status, 201);
  assert.equal(created.body.lesson.source, 'explore');
  assert.equal(created.body.lesson.status, 'ready');
  assert.equal((await f.request(path, data)).status, 200);
  assert.equal((await f.request(path, { ...data, source: undefined })).status, 409);
  assert.equal(f.calls.length, 2);
  await f.restart();
  assert.equal((await f.request(path)).body.lessons[0].source, 'explore');
  assert.equal((await f.request(path + '/' + data.id)).body.lesson.source, 'explore');
  assert.equal((await f.request(path + '/' + data.id, undefined, f.other)).status, 404);
});

test('captured card revision protects new turns and renamed cards, including clock rollback', async (t) => {
  const f = await fixture(t);
  const first = (await f.create({ relation: 'root', title: '原名' })).body.conversation;
  const version = (c) => c.id + '?revision=' + encodeURIComponent(c.updatedAt);
  const rename = (c, title) => f.patch('conversations', version(c), { title });
  const drop = (c, params) => f.delete('conversations', version(c), params);
  const turn = (await f.chat(first.id, '另一端刚保存的提问')).body.conversation;
  assert.equal((await drop(first)).status, 409);
  assert.equal((await rename(first, '过期名称')).status, 409);
  assert.equal((await drop(first, { token: f.other.token })).status, 404);
  assert.deepEqual((await f.snapshot()).body.conversations, [turn]);
  assert.ok(turn.updatedAt > first.updatedAt);
  const next = (await rename(turn, '新名')).body.conversation;
  assert.ok(next.updatedAt > turn.updatedAt);
  assert.equal((await rename(turn, '迟到的旧表单')).status, 409);
  assert.equal((await drop(turn)).status, 409);
  assert.equal((await f.delete('conversations', first.id + '?revision=')).status, 409);
  assert.deepEqual((await f.snapshot()).body.conversations, [next]);

  const future = '2099-01-01T00:00:00.000Z';
  f.db().prepare('UPDATE explore_conversations SET updated_at=? WHERE id=?').run(future, first.id);
  const fresh = (await f.chat(first.id, '时钟拨回后提交')).body.conversation;
  assert.ok(fresh.updatedAt > future);
  const renamed = (await rename(fresh, '最终名称')).body.conversation;
  assert.ok(renamed.updatedAt > fresh.updatedAt);
  await f.restart();
  assert.equal((await drop(fresh)).status, 409);
  assert.equal((await drop(renamed)).status, 200);
  assert.equal((await drop(renamed)).status, 404);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMailJournal,
  hubIntent,
  inbox,
  localDay,
  lookup,
  mailKey,
  mailReceipt,
  prepareMail,
  priority,
  radarUpdates,
  todayAgenda,
  verifyInbox,
} from '../web/src/pa-hub.ts';
import { createFullDemoRouter } from '../web/src/full-demo-runtime.ts';

test('quick queries are read-only and bounded, leaving requests to act or compose to the chat', () => {
  for (const [input, kind] of [
    ['梳理今天的安排', 'agenda'],
    ['今天有什么安排？', 'agenda'],
    ['请帮我看看未读邮件', 'mail'],
    ['看看学习进度', 'learning'],
    ['回顾最近的记录', 'memory'],
    ['查看探索记录', 'explore'],
  ])
    assert.equal(hubIntent(input), kind);
  for (const input of [
    '邮件发给经理',
    '请取消今天的日程',
    '学习如何写代码',
    '帮我写一封邮件',
    '记住我喜欢咖啡',
    '归档所有未读邮件',
    '帮我看看未读邮件，并回复',
    '请介绍一下探索',
  ])
    assert.equal(hubIntent(input), undefined);
});
const ordinary = {
  uid: 1,
  subject: '近况',
  from: '收件人 <demo@example.invalid>',
  date: null,
  seen: false,
  flagged: false,
};
const urgent = { ...ordinary, uid: 2, subject: '紧急反馈' };
const starred = { ...ordinary, uid: 3, flagged: true };
const source = { account: { address: 'a@example.invalid', updatedAt: '1' } };
test('opening the brief reads only today, unscheduled todos, unread mail and radar without a scan', async () => {
  const day = localDay();
  const abort = new AbortController();
  const request = async (path, body, method, signal) => {
    assert.equal(method, 'GET');
    assert.equal(body, undefined);
    assert.equal(signal, abort.signal);
    if (path === '/mail/account') return source;
    if (path === '/mail/messages?mailbox=INBOX&unread=1&limit=20')
      return {
        messages: [ordinary, urgent, starred, { ...ordinary, uid: 4, seen: true }],
        uidValidity: '1',
      };
    if (path === '/focus-radar')
      return {
        items: [
          { id: 'read', readAt: 'yesterday' },
          { id: 'unread', readAt: null },
        ],
      };
    if (path === '/superagent/agenda?from=' + day + '&to=' + day)
      return {
        items: [
          { date: null, kind: 'todo', id: 1 },
          { date: day, done: true, id: 2 },
          { date: day, id: 3, time: '14:30' },
          { date: '2001-11-11', id: 4 },
          { date: day, id: 5, time: '08:00' },
        ],
      };
    assert.fail(path);
  };
  const box = await inbox(request, abort.signal);
  assert.deepEqual(box.messages.map(priority), ['已加星', '主题提醒', '未读']);
  assert.deepEqual(
    (await todayAgenda(request, abort.signal)).map((item) => item.id),
    [5, 3, 1],
  );
  assert.deepEqual(
    (await radarUpdates(request, abort.signal)).map((item) => item.id),
    ['unread'],
  );
  assert.deepEqual((await inbox(async () => ({ account: null }))).messages, []);
});
test('mismatched mailbox, validity, sender, move destination and ambiguous archives cannot be confirmed', async () => {
  const req = async (path) =>
    path === '/mail/account' ? source : { messages: [ordinary], uidValidity: '7' };
  const box = await inbox(req);
  await verifyInbox(req, box, ordinary);
  for (const changed of [{ account: 'other' }, { validity: '8' }])
    await assert.rejects(verifyInbox(req, { ...box, ...changed }, ordinary), /状态已变化/);
  await assert.rejects(verifyInbox(req, box, { ...ordinary, from: 'someone else' }), /状态已变化/);
  const archive = { specialUse: '\\Archive', path: 'Archives' };
  for (const mailboxes of [[], [archive, archive], [{ path: '归档' }]])
    await assert.rejects(
      prepareMail(async () => ({ mailboxes }), ordinary, 'move'),
      /唯一的归档/,
    );
  const good = {
    id: 'a',
    action: 'move',
    state: 'prepared',
    mailbox: 'INBOX',
    messages: [{ ...ordinary, from: 'demo@example.invalid' }],
    destination: 'Archives',
  };
  const preview = (change) =>
    prepareMail(
      async (path) =>
        path === '/mail/mailboxes' ? { mailboxes: [archive] } : { ...good, ...change },
      ordinary,
      'move',
    );
  assert.deepEqual(await preview({}), good);
  for (const change of [
    { messages: [{ ...ordinary, uid: 8 }] },
    { messages: [{ ...ordinary, from: 'elsewhere' }] },
    { destination: 'Trash' },
    { state: 'done' },
  ])
    await assert.rejects(preview(change), /不一致/);
});
test('shared mail confirmations outlive cards and only the original receipt can be checked', async () => {
  const pending = new Map();
  const storage = () => ({
    getItem: (key) => pending.get(key),
    setItem: (key, value) => pending.set(key, value),
    removeItem: (key) => pending.delete(key),
  });
  const journal = createMailJournal(storage);
  const box = { account: 'first', validity: '42' };
  const key = mailKey('server/a', box, ordinary);
  const preview = {
    id: 'one',
    action: 'move',
    mailbox: 'INBOX',
    destination: 'Archive',
    messages: [{ uid: ordinary.uid }],
  };
  let notifications = 0;
  const detach = journal.subscribe(() => notifications++);
  const rejectDuplicate = () => assert.fail('duplicate submission');
  const preparing = journal.run(key, undefined, 'prepare', async (save) => save({ preview }));
  await journal.run(key, undefined, 'prepare', rejectDuplicate);
  await preparing;
  const seen = journal.snapshot().get(key);
  assert.equal(seen.preview.id, 'one');
  assert.equal(pending.size, 0);
  const gate = Promise.withResolvers();
  const confirming = journal.run(key, seen, 'confirm', async (save) => {
    save({ preview, uncertain: true });
    await gate.promise;
    throw new DOMException('left PA', 'AbortError');
  });
  await journal.run(key, seen, 'confirm', rejectDuplicate);
  await journal.run(key, journal.snapshot().get(key), 'check', rejectDuplicate);
  detach();
  const previous = notifications;
  gate.resolve();
  await assert.rejects(confirming, { name: 'AbortError' });
  assert.equal(notifications, previous);
  assert.ok(previous > 0);
  await journal.run(key, seen, 'confirm', rejectDuplicate);
  assert.deepEqual(journal.snapshot().get(key), { preview, uncertain: true });
  assert.equal(pending.size, 1);
  assert.match([...pending.keys()][0], /^astral\.pa\.pending-mail:[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse([...pending.values()][0]), {
    id: 'one',
    action: 'move',
    destination: 'Archive',
  });
  const afterReload = createMailJournal(storage);
  for (const other of [
    mailKey('server/b', box, ordinary),
    mailKey('server/a', { ...box, account: 'other' }, ordinary),
    mailKey('server/a', { ...box, validity: '43' }, ordinary),
    mailKey('server/a', box, urgent),
  ]) {
    await afterReload.restore(other, ordinary.uid);
    assert.equal(afterReload.snapshot().has(other), false);
  }
  await afterReload.restore(key, ordinary.uid);
  const original = afterReload.snapshot().get(key);
  assert.deepEqual(original, { preview, uncertain: true });
  await afterReload.run(key, original, 'check', async (save) => save({ done: '已归档' }));
  assert.equal(pending.size, 0);
  const blocked = createMailJournal(() => {
    throw new Error('storage disabled');
  });
  await blocked.restore(key, ordinary.uid);
  await blocked.run(key, undefined, 'confirm', async (save) => save({ preview, uncertain: true }));
  assert.deepEqual(blocked.snapshot().get(key), original);
});
test('only newer unread snapshots supersede a read receipt, never an unknown or archived action', async () => {
  const journal = createMailJournal();
  const key = 'same-mail';
  const before = journal.snapshot();
  const done = { done: '已标记为已读', completedRead: true };
  await journal.run(key, undefined, 'confirm', async (save) => save(done));
  journal.reconcileUnread(key, before);
  assert.equal(journal.snapshot().get(key), done);
  journal.reconcileUnread(key, journal.snapshot());
  assert.equal(journal.snapshot().has(key), false);
  for (const protectedState of [{ uncertain: true }, { done: '已归档' }]) {
    await journal.run(key, journal.snapshot().get(key), 'check', async (save) =>
      save(protectedState),
    );
    journal.reconcileUnread(key, journal.snapshot());
    assert.equal(journal.snapshot().get(key), protectedState);
  }
});
test('a lost write receipt triggers one read and never a second mutation', async () => {
  const preview = {
    id: 'test',
    action: 'read',
    mailbox: 'INBOX',
    destination: null,
    messages: [ordinary],
  };
  const calls = [];
  const result = await mailReceipt(
    async (path, body) => {
      calls.push([path, body]);
      if (body) throw Error('lost');
      return { ...preview, state: 'unknown' };
    },
    preview,
    true,
  );
  assert.deepEqual(calls, [
    ['/mail/actions/test/confirm', { confirm: true }],
    ['/mail/actions/test', undefined],
  ]);
  assert.equal(result.state, 'unknown');
  for (const invalid of [{ state: 'unexpected' }, { messages: null }, { messages: [null] }])
    await assert.rejects(
      mailReceipt(async () => ({ ...result, ...invalid }), preview, false),
      /不匹配/,
    );
  await assert.rejects(
    mailReceipt(async () => ({ ...preview, id: 'different', state: 'done' }), preview, false),
    /不匹配/,
  );
  await assert.rejects(
    mailReceipt(
      async () => {
        throw new DOMException('changed', 'AbortError');
      },
      preview,
      true,
    ),
    { name: 'AbortError' },
  );
});
test('demo client and real PA use the same typed read paths, source offsets and learning source', async () => {
  const base = 'https://demo.astral.invalid';
  const route = createFullDemoRouter(base);
  const req = async (path, body, method, signal) => {
    const response = await route(
      new Request(base + '/api' + path, {
        method: method ?? (body ? 'POST' : 'GET'),
        signal,
        body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    if (!response.ok) throw Error(path + ' ' + response.status);
    return response.json();
  };
  const signal = new AbortController().signal;
  for (const kind of ['learning', 'memory', 'explore']) {
    const items = await lookup(req, kind, signal);
    assert.ok(items.length > 0 && items.length <= 3);
    assert.equal(items[0].sourceRef.type, kind);
    assert.equal(items[0].action.type, 'open-' + kind);
  }
  const { conversation } = await req('/explore/conversations', {
    relation: 'root',
    title: '测试',
    importText: '甲乙甲乙',
  });
  const sub = {
    relation: 'child',
    sourceConversationId: conversation.id,
    anchor: '乙',
    sourceOffset: 3,
  };
  assert.equal((await req('/explore/conversations', sub)).conversation.sourceOffset, 3);
  await assert.rejects(req('/explore/conversations', { ...sub, sourceOffset: 2 }), /400/);
  const lesson = {
    id: crypto.randomUUID(),
    topic: '潮汐与引力',
    level: 'beginner',
    choiceCount: 1,
    shortCount: 0,
    source: 'explore',
  };
  const posted = (await req('/learning/lessons', lesson)).lesson;
  const stored = (await req('/learning/lessons/' + lesson.id)).lesson;
  for (const field of Object.keys(lesson)) {
    assert.equal(posted[field], lesson[field]);
    assert.equal(stored[field], lesson[field]);
  }
  assert.equal((await req('/learning/lessons')).lessons[0].source, 'explore');
  await assert.rejects(req('/learning/lessons', { ...lesson, source: undefined }), /409/);
});

test('offline Explore memory ids survive server-style retry and deletion without resurrection', async () => {
  const origin = 'https://demo.astral.invalid';
  const route = createFullDemoRouter(origin);
  const post = (path, method, body) =>
    route(
      new Request(origin + '/api/memory' + path, {
        method,
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  const input = { id: crypto.randomUUID(), key: '合成洞见', content: '一句话', kind: 'inference' };
  const saved = (await (await post('', 'POST', input)).json()).memory;
  assert.equal(saved.id, input.id);
  assert.equal((await post('', 'POST', input)).status, 409);
  assert.equal((await post('/' + input.id, 'DELETE', { revision: saved.revision })).status, 200);
  assert.equal((await post('', 'POST', input)).status, 409);
});

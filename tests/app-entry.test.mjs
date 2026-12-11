import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  appDraftTextLimit,
  appEntryFromLaunchSearch,
  appEntryUrl,
  appEntryUrlLimit,
  createAppEntryInbox,
  destinationFromNotification,
  destinationFromNotificationRef,
  draftEntryFromNative,
  parseAppEntry,
  parseAppEntryUrl,
} from '../shared/app-entry.mjs';
import { notificationPayload } from '../shared/notifications.mjs';
import { appEntryInbox, listenAppEntry } from '../web/src/app-entry.ts';

const id = () => randomUUID();
const mailTarget = () => ({
  type: 'mail',
  mailbox: 'INBOX',
  uid: 42,
  revision: 'a'.repeat(64),
  uidValidity: '1',
});

test('entry URLs parse into pages, conversations and notifications', () => {
  const conversation = id(),
    task = id(),
    notice = id();
  assert.deepEqual(parseAppEntryUrl('astralhub://page?page=mail'), {
    type: 'page',
    page: 'mail',
  });
  assert.deepEqual(parseAppEntryUrl('ASTRALHUB://PAGE?page=workspace'), {
    type: 'page',
    page: 'workspace',
  });
  assert.deepEqual(parseAppEntryUrl(`astralhub://conversation?id=${conversation}`), {
    type: 'conversation',
    id: conversation,
  });
  assert.deepEqual(
    parseAppEntryUrl(`astralhub://conversation?id=${conversation}&taskId=${task}`),
    { type: 'conversation', id: conversation, taskId: task },
  );
  assert.deepEqual(parseAppEntryUrl(`astralhub://notification?id=${notice}`), {
    type: 'notification',
    id: notice,
  });
});

test('entry URLs only open the pages an entry may open', () => {
  const allowed = [
    'pi',
    'superagent',
    'workspace',
    'focus-radar',
    'mail',
    'social',
    'investment',
    'learning',
    'pet',
    'yushe',
    'tarot',
    'gallery',
    'history',
    'plugins',
  ];
  for (const name of allowed)
    assert.deepEqual(parseAppEntryUrl(`astralhub://page?page=${name}`)?.page, name);
  for (const name of ['settings', 'account', 'admin', 'Mail', 'pi%00', ''])
    assert.equal(parseAppEntryUrl(`astralhub://page?page=${name}`), null, name);
});

test('SuperAgent keeps the same wire and allows a legacy view only on that page', () => {
  const original = { type: 'page', page: 'superagent' };
  const legacy = { ...original, view: 'legacy' };
  const url = 'astralhub://page?page=superagent';
  assert.deepEqual(parseAppEntryUrl(url), original);
  assert.equal(appEntryUrl(original), url);
  assert.deepEqual(parseAppEntryUrl(url + '&view=legacy'), legacy);
  assert.equal(appEntryUrl(legacy), url + '&view=legacy');
  assert.equal(appEntryUrl({ ...legacy, page: 'focus-radar' }), '');
  for (const query of [
    'page=superagent&view=',
    'page=superagent&view=pa',
    'page=superagent&view=legacy&%76iew=legacy',
    'page=superagent&page=superagent',
    'page=focus-radar&view=legacy',
    'page=superagent&__proto__=legacy',
  ]) assert.equal(parseAppEntryUrl('astralhub://page?' + query), null, query);
});

test('malformed or forged entry URLs are ignored', () => {
  const conversation = id();
  const forged = [
    '',
    'astralhub',
    'astralhub:',
    'astralhub://',
    'astralhub://page',
    `astralhub://page?page=mail&name=pi`,
    `astralhub://page?page=mail&type=conversation`,
    `astralhub://page?page=mail&action=delete`,
    `astralhub://page/?page=mail`,
    `astralhub://page/x?page=mail`,
    `astralhub://page:80?page=mail`,
    `astralhub://user@page?page=mail`,
    `astralhub://page?page=mail#x`,
    'astralhub:page?page=mail',
    'https://page.example/?page=mail',
    `http://astralhub.page/conversation?id=${conversation}`,
    'javascript://page?page=mail',
    'astralhubx://page?page=mail',
    'astralhubx:page?page=mail',
    `astralhub://conversation?id=${id().toUpperCase()}`,
    `astralhub://conversation?id=${id().replaceAll('-', '')}`,
    `astralhub://conversation?id=${conversation}&taskId=1`,
    `astralhub://conversation`,
    `astralhub://notification?id=${conversation}&send=1`,
    `astralhub://notification?id=../${conversation}`,
    `astralhub://notification?id=${conversation}%00`,
    'astralhub://conversation?id=ffffffff-ffff-0fff-0fff-ffffffffffff',
    'astralhub://page?page=sup\neragent',
    'astralhub://draft?text=%x',

    `astralhub://compose?text=hello`,
    `astralhub://send?text=hello`,
    `astralhub://page?page=mail&q=${'a'.repeat(appEntryUrlLimit)}`,
    null,
    undefined,
    42,
    {},
  ];
  for (const value of forged)
    assert.equal(parseAppEntryUrl(value), null, String(value).slice(0, 80));
});

test('entry objects reject unknown fields and shapes', () => {
  const conversation = id();
  assert.deepEqual(parseAppEntry({ type: 'conversation', id: conversation }), {
    type: 'conversation',
    id: conversation,
  });
  assert.equal(
    parseAppEntry({ type: 'conversation', id: conversation, taskId: undefined }).taskId,
    undefined,
  );
  for (const value of [
    null,
    'astralhub://page?page=mail',
    [],
    { type: 'page', page: 'pi', action: 'send' },
    { type: 'conversation', id: conversation, send: true },
    { type: 'conversation', id: conversation, taskId: null },
    { type: 'notification', id: conversation, read: false },
    { type: 'notification', id: conversation, owner: 'someone-else' },
    { type: 'compose', text: 'hello' },
    { type: '__proto__', page: 'pi' },
  ])
    assert.equal(parseAppEntry(value), null);
});

test('entry URLs are rebuilt only from valid entries', () => {
  const conversation = id();
  assert.equal(
    appEntryUrl({ type: 'conversation', id: conversation }),
    `astralhub://conversation?id=${conversation}`,
  );
  assert.equal(appEntryUrl({ type: 'page', page: 'pi' }), 'astralhub://page?page=pi');
  assert.equal(
    parseAppEntryUrl(appEntryUrl({ type: 'notification', id: conversation })).id,
    conversation,
  );
  assert.equal(appEntryUrl({ type: 'page', page: 'settings' }), '');
  assert.equal(appEntryUrl(null), '');
});

test('existing web launch links become entries and keep their precedence', () => {
  const notice = id(),
    conversation = id();
  assert.deepEqual(appEntryFromLaunchSearch(`?notification=${notice}&piConversation=${conversation}`), {
    type: 'notification',
    id: notice,
  });
  assert.deepEqual(appEntryFromLaunchSearch(`?piConversation=${conversation}`), {
    type: 'conversation',
    id: conversation,
  });
  for (const search of [
    '',
    '?piTask=' + id(),
    '?piConversation=not-an-id',
    '?piConversation=' + conversation.toUpperCase(),
    '?notification=1&piConversation=2',
    `?piConversation=${conversation}&notification=invalid`,
    `?notification=${notice}&piConversation=invalid`,
    `?piConversation=${conversation}&piConversation=${conversation}`,
    `?notification=${notice}&%6eotification=${notice}&piConversation=${conversation}`,

    null,
    undefined,
  ])
    assert.equal(appEntryFromLaunchSearch(search), null, String(search));
});

test('notification taps resolve through the notification id when one is present', () => {
  const notice = id(),
    conversation = id();
  const payload = notificationPayload(
    {
      id: notice,
      kind: 'completed',
      title: 't',
      body: 'b',
      conversationId: conversation,
      taskId: null,
      createdAt: new Date().toISOString(),
    },
    'owner',
    false,
  );
  assert.deepEqual(destinationFromNotificationRef(payload), { type: 'notification', id: notice });
  // A fetched notice leads by its content; its own id is not a destination.
  assert.deepEqual(destinationFromNotification(payload), {
    type: 'conversation',
    id: conversation,
  });
  assert.deepEqual(
    destinationFromNotification({ ...payload, target: { type: 'contacts' } }),
    { type: 'target', target: { type: 'contacts' }, noticeId: notice },
  );
  const opened = destinationFromNotification({ ...payload, target: mailTarget() });
  assert.equal(opened.type, 'target');
  assert.equal(opened.noticeId, notice);
  assert.deepEqual(opened.target, mailTarget());
  assert.match(destinationFromNotification({ target: { type: 'contacts' } }).noticeId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(destinationFromNotification({ id: notice, kind: 'plugin' }), {
    type: 'page',
    page: 'pi',
  });
  assert.deepEqual(destinationFromNotification(null), { type: 'page', page: 'pi' });
  assert.deepEqual(destinationFromNotification({ target: { type: 'unknown' } }), {
    type: 'page',
    page: 'pi',
  });
});

test('notification references without an id open their target or conversation directly', () => {
  const conversation = id(),
    task = id();
  const mail = destinationFromNotificationRef({ target: mailTarget() });
  assert.equal(mail.type, 'target');
  assert.match(mail.noticeId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(destinationFromNotificationRef({ conversationId: conversation, taskId: task }), {
    type: 'conversation',
    id: conversation,
    taskId: task,
  });
  assert.deepEqual(destinationFromNotificationRef({ conversationId: conversation }), {
    type: 'conversation',
    id: conversation,
  });
  for (const value of [
    null,
    'x',
    {},
    { id: 'not-an-id' },
    { id: 'not-an-id', conversationId: conversation },
    { id: 7 },
    { target: { type: 'mail', mailbox: 'INBOX' } },
    { target: { type: 'assistant', conversationId: conversation } },
    { target: { type: 'mail', ...mailTarget(), owner: 'someone-else' } },
    { conversationId: 'not-an-id' },
    { conversationId: conversation, taskId: 'bad' },
    { conversationId: conversation, taskId: { nested: true } },
    { target: { type: 'unknown' }, conversationId: conversation },
    { target: 'mail', conversationId: conversation },
    { target: null, conversationId: null, taskId: null },
  ])
    assert.equal(destinationFromNotificationRef(value), null, JSON.stringify(value));
});

test('entries that need an account wait for sign-in and a newer entry replaces them', () => {
  const inbox = createAppEntryInbox();
  const conversation = id(),
    notice = id();
  assert.equal(inbox.receive(null, false), null);
  assert.deepEqual(inbox.receive({ type: 'page', page: 'mail' }, false), {
    type: 'page',
    page: 'mail',
  });
  assert.equal(inbox.take(), null);
  assert.equal(inbox.receive({ type: 'conversation', id: conversation }, false), null);
  assert.equal(inbox.receive({ type: 'notification', id: notice }, false), null);
  assert.deepEqual(inbox.take(), { type: 'notification', id: notice });
  assert.equal(inbox.take(), null);
  assert.equal(inbox.receive({ type: 'conversation', id: conversation }, false), null);
  assert.deepEqual(inbox.receive({ type: 'page', page: 'pi' }, false), { type: 'page', page: 'pi' });
  assert.equal(inbox.take(), null);
  assert.deepEqual(inbox.receive({ type: 'conversation', id: conversation }, true), {
    type: 'conversation',
    id: conversation,
  });
  assert.equal(inbox.take(), null);
});

test('personal pages opened by native links wait for an account and retain the requested view', () => {
  const inbox = createAppEntryInbox();
  for (const query of ['superagent', 'superagent&view=legacy', 'focus-radar']) {
    const entry = parseAppEntryUrl('astralhub://page?page=' + query);
    assert.equal(inbox.receive(entry, false), null);
    assert.deepEqual(inbox.take(), entry);
    assert.equal(inbox.take(), null);
    assert.deepEqual(inbox.receive(entry, true), entry);
  }
});

// Stands in for the native plugin: an entry kept before the web layer attaches is
// delivered when the listener registers, later entries when the app is already open.
function fakeNative(retained = []) {
  const listeners = new Set();
  const state = { removed: 0 };
  const source = () => ({
    async addListener(name, callback) {
      assert.equal(name, 'appEntry');
      listeners.add(callback);
      // The native bridge answers asynchronously.
      await settle();
      for (const event of retained.splice(0)) callback(event);
      return {
        remove: async () => {
          listeners.delete(callback);
          state.removed++;
        },
      };
    },
  });
  return {
    source,
    state,
    emit: (event) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('an entry kept from a cold start is delivered once the web layer listens', async () => {
  const conversation = id();
  const native = fakeNative([{ url: `astralhub://conversation?id=${conversation}` }]);
  const received = [];
  listenAppEntry((entry) => received.push(entry), native.source);
  assert.deepEqual(received, []);
  await settle();
  assert.deepEqual(received, [{ type: 'conversation', id: conversation }]);
  native.emit({ url: 'astralhub://page?page=mail' });
  assert.deepEqual(received, [
    { type: 'conversation', id: conversation },
    { type: 'page', page: 'mail' },
  ]);
});

test('malformed native entries never reach the app and a stopped listener hears nothing', async () => {
  const native = fakeNative([
    { url: 'astralhub://page?page=mail&action=delete' },
    { url: 'astralhub://page?page=superagent&view=legacy&view=legacy' },
    { url: 'https://evil.example/?piConversation=' + id() },
    { url: 42 },
    {},
  ]);
  const received = [];
  const stop = listenAppEntry((entry) => received.push(entry), native.source);
  await settle();
  assert.deepEqual(received, []);
  stop();
  await settle();
  assert.equal(native.state.removed, 1);
  native.emit({ url: 'astralhub://page?page=mail' });
  assert.deepEqual(received, []);
});

test('nothing listens for native entries outside the Android app', () => {
  const received = [];
  const stop = listenAppEntry((entry) => received.push(entry));
  assert.equal(typeof stop, 'function');
  stop();
  assert.deepEqual(received, []);
});

test('an entry that waits for sign-in is applied once the account is ready', async () => {
  const notice = id();
  const native = fakeNative([{ url: `astralhub://notification?id=${notice}` }]);
  const applied = [];
  let signedIn = false;
  const stop = listenAppEntry((entry) => {
    const ready = appEntryInbox.receive(entry, signedIn);
    if (ready) applied.push(ready);
  }, native.source);
  await settle();
  assert.deepEqual(applied, []);
  signedIn = true;
  assert.deepEqual(appEntryInbox.take(), { type: 'notification', id: notice });
  assert.equal(appEntryInbox.take(), null);
  stop();
});

test('a link can only bring in text as a link, and only text that says something', () => {
  assert.deepEqual(parseAppEntryUrl('astralhub://draft?text=hello%20world'), {
    type: 'draft',
    source: 'link',
    text: 'hello world',
    truncated: false,
  });
  assert.deepEqual(
    parseAppEntryUrl(`astralhub://DRAFT?source=link&text=${encodeURIComponent('第一行\n第二行')}`),
    { type: 'draft', source: 'link', text: '第一行\n第二行', truncated: false },
  );
  // An address is bounded by its own limit, which is far below the composer's.
  const room = appEntryUrlLimit - 'astralhub://draft?text='.length;
  for (const value of [
    'astralhub://draft',
    'astralhub://draft?text=',
    'astralhub://draft?text=%20%0A%09',
    'astralhub://draft?text=hello&source=share',
    'astralhub://draft?text=hello&source=selection',
    'astralhub://draft?text=hello&send=1',
    'astralhub://draft?text=hello&truncated=true',
    `astralhub://draft?text=${'a'.repeat(room + 1)}`,
    'astralhub://draft?text=hello#x',
    'astralhub://draft/?text=hello',
  ])
    assert.equal(parseAppEntryUrl(value), null, String(value).slice(0, 60));
  assert.equal(parseAppEntryUrl(`astralhub://draft?text=${'a'.repeat(room)}`).text.length, room);
  assert.ok(room < appDraftTextLimit);
});

test('a draft entry is strict and only carries text that fits the composer', () => {
  const draft = { type: 'draft', source: 'share', text: 'hello' };
  assert.deepEqual(parseAppEntry(draft), { ...draft, truncated: false });
  assert.deepEqual(
    parseAppEntry({ ...draft, truncated: true }),
    { ...draft, truncated: true },
  );
  for (const value of [
    { ...draft, send: true },
    { ...draft, conversationId: id() },
    { ...draft, source: 'clipboard' },
    { ...draft, text: '  ' },
    { ...draft, text: '' },
    { ...draft, text: 'a'.repeat(appDraftTextLimit + 1) },
    { ...draft, text: { nested: 'x' } },
    { ...draft, truncated: 'false' },
    { type: 'compose', text: 'hello' },
  ])
    assert.equal(parseAppEntry(value), null, JSON.stringify(value).slice(0, 80));
  assert.equal(appDraftTextLimit, 8000);
});

test('draft entries rebuild into addresses only while complete', () => {
  const entry = { type: 'draft', source: 'link', text: '你好 world', truncated: false };
  const url = appEntryUrl(entry);
  assert.equal(
    url,
    'astralhub://draft?' + new URLSearchParams({ source: 'link', text: '你好 world' }),
  );
  assert.ok(!url.includes('truncated'));
  assert.deepEqual(parseAppEntryUrl(url), entry);
  assert.equal(appEntryUrl({ ...entry, truncated: true }), '');
  assert.equal(appEntryUrl({ type: 'draft', source: 'share', text: 'x' }), '');
  assert.equal(appEntryUrl({ ...entry, text: '星'.repeat(1000) }), '');
});

test('a system share is brought in as it is and a selection is quoted', () => {
  assert.deepEqual(draftEntryFromNative({ source: 'share', text: '第一行\r\n第二行\r第三行' }), {
    entry: { type: 'draft', source: 'share', text: '第一行\n第二行\n第三行', truncated: false },
  });
  assert.deepEqual(
    draftEntryFromNative({ source: 'selection', text: 'vivo 限制了日历权限。\n只能改用系统选择器。' }),
    {
      entry: {
        type: 'draft',
        source: 'selection',
        text: '> vivo 限制了日历权限。\n> 只能改用系统选择器。\n\n',
        truncated: false,
      },
    },
  );
  assert.equal(
    draftEntryFromNative({ source: 'selection', text: '只有一行' }).entry.text,
    '> 只有一行\n\n',
  );
});

test('blank and unsupported shares are rejected instead of filling the composer', () => {
  for (const text of ['', '   ', '\n\t ', undefined])
    assert.deepEqual(draftEntryFromNative({ source: 'share', text }), { rejection: 'blank' });
  assert.deepEqual(draftEntryFromNative({ source: 'share', text: ' \n' }), { rejection: 'blank' });
  assert.deepEqual(draftEntryFromNative({ source: 'share', unsupported: true }), {
    rejection: 'unsupported',
  });
  assert.deepEqual(
    draftEntryFromNative({ source: 'selection', unsupported: true, text: 'ignored' }),
    { rejection: 'unsupported' },
  );
});

test('text longer than the composer is cut and says so', () => {
  const long = '星'.repeat(appDraftTextLimit + 500);
  const share = draftEntryFromNative({ source: 'share', text: long }).entry;
  assert.equal(share.text.length, appDraftTextLimit);
  assert.equal(share.text, '星'.repeat(appDraftTextLimit));
  assert.equal(share.truncated, true);
  // A quoted text ends with room for the question, counted within the same limit.
  const selection = draftEntryFromNative({ source: 'selection', text: long }).entry;
  assert.equal(selection.text.length, appDraftTextLimit);
  assert.ok(selection.text.startsWith('> '));
  assert.ok(selection.text.endsWith('\n\n'));
  assert.equal(selection.truncated, true);
  // A multi-line selection is cut by the length of its quoted form, not of its raw text.
  // "x\n" repeated ends with an empty line, which is quoted as well.
  const lines = draftEntryFromNative({ source: 'selection', text: 'x\n'.repeat(1999) }).entry;
  assert.equal(lines.text.length, appDraftTextLimit);
  assert.ok(lines.text.endsWith('\n\n'));
  assert.equal(lines.truncated, true);
  assert.deepEqual(
    draftEntryFromNative({ source: 'selection', text: 'x\n'.repeat(1998) }).entry,
    {
      type: 'draft',
      source: 'selection',
      text: '> x\n'.repeat(1998) + '> \n\n',
      truncated: false,
    },
  );
  // The native side may already have cut the text.
  assert.deepEqual(
    draftEntryFromNative({ source: 'share', text: 'a'.repeat(10), overflow: true }).entry,
    { type: 'draft', source: 'share', text: 'a'.repeat(10), truncated: true },
  );
  // Whatever length the native side hands over, the composer limit holds.
  const native = draftEntryFromNative({ source: 'share', text: 'x'.repeat(appDraftTextLimit + 1) })
    .entry;
  assert.equal(native.text.length, appDraftTextLimit);
  assert.equal(native.truncated, true);
  // No half of a character pair is left at the cut.
  const pair = draftEntryFromNative({
    source: 'share',
    text: 'a'.repeat(appDraftTextLimit - 1) + '😀',
  }).entry;
  assert.equal(pair.text, 'a'.repeat(appDraftTextLimit - 1));
  assert.equal(pair.truncated, true);
});

test('a malformed native share never reaches the app', () => {
  for (const value of [
    null,
    undefined,
    'share',
    42,
    [],
    {},
    { text: 'hello' },
    { source: 'link', text: 'hello' },
    { source: 'clipboard', text: 'hello' },
    { source: 'share', text: 7 },
    { source: 'share', text: 'hello', action: 'send' },
    { source: 'share', text: 'hello', unsupported: false },
    { source: 'share', text: 'hello', overflow: 'yes' },
  ])
    assert.equal(draftEntryFromNative(value), null, JSON.stringify(value)?.slice(0, 80));
});

test('the sign-in page can tell that an entry is waiting', () => {
  const inbox = createAppEntryInbox();
  assert.equal(inbox.waiting(), null);
  const draft = { type: 'draft', source: 'share', text: 'hello', truncated: false };
  assert.equal(inbox.receive(draft, false), null);
  assert.equal(inbox.waiting(), draft);
  assert.deepEqual(inbox.receive({ type: 'page', page: 'pi' }, false), { type: 'page', page: 'pi' });
  assert.equal(inbox.waiting(), null);
  assert.equal(inbox.receive(draft, true), draft);
  assert.equal(inbox.waiting(), null);
});

test('native shares reach the app as draft entries and rejections are reported', async () => {
  const native = fakeNative([{ draft: { source: 'share', text: '冷启动分享' } }]);
  const received = [],
    rejected = [];
  const stop = listenAppEntry(
    (entry) => received.push(entry),
    native.source,
    (reason) => rejected.push(reason),
  );
  await settle();
  assert.deepEqual(received, [
    { type: 'draft', source: 'share', text: '冷启动分享', truncated: false },
  ]);
  native.emit({ draft: { source: 'selection', text: '划词内容' } });
  native.emit({ url: 'astralhub://draft?text=链接内容' });
  native.emit({ draft: { source: 'share', text: '  ' } });
  native.emit({ draft: { source: 'share', unsupported: true } });
  native.emit({ draft: { source: 'share', text: 'x', send: true } });
  native.emit({ draft: null });
  native.emit({ url: 'astralhub://draft?text=x&source=share' });
  assert.deepEqual(received, [
    { type: 'draft', source: 'share', text: '冷启动分享', truncated: false },
    { type: 'draft', source: 'selection', text: '> 划词内容\n\n', truncated: false },
    { type: 'draft', source: 'link', text: '链接内容', truncated: false },
  ]);
  assert.deepEqual(rejected, ['blank', 'unsupported']);
  stop();
  native.emit({ draft: { source: 'share', text: '停止后' } });
  assert.equal(received.length, 3);
  assert.deepEqual(rejected, ['blank', 'unsupported']);
});

test('a shared text waits for sign-in and is then handed over once', async () => {
  const native = fakeNative([{ draft: { source: 'share', text: '等你登录' } }]);
  const applied = [];
  let signedIn = false;
  const stop = listenAppEntry((entry) => {
    const ready = appEntryInbox.receive(entry, signedIn);
    if (ready) applied.push(ready);
  }, native.source);
  await settle();
  assert.deepEqual(applied, []);
  assert.deepEqual(appEntryInbox.waiting(), {
    type: 'draft',
    source: 'share',
    text: '等你登录',
    truncated: false,
  });
  signedIn = true;
  assert.deepEqual(appEntryInbox.take(), {
    type: 'draft',
    source: 'share',
    text: '等你登录',
    truncated: false,
  });
  assert.equal(appEntryInbox.take(), null);
  assert.equal(appEntryInbox.waiting(), null);
  stop();
});

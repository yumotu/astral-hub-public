import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acknowledgeOne,
  acknowledgeThrough,
  earlierUnread,
  matchesUnreadPage,
} from '../web/src/notification-receipts.ts';

function inbox(cursor) {
  return {
    cursor,
    unread: cursor,
    notifications: Array.from({ length: Math.min(50, cursor) }, (_, i) => ({
      id: 'id-' + (cursor - i),
      seq: cursor - i,
      readAt: null,
    })),
  };
}
const now = '2030-10-20T08:00:00Z';

test('只有未读数超出最近窗口才显示翻页；拒绝旧服务重发首页和乱序、已读、错误游标', () => {
  assert.equal(earlierUnread(inbox(50)), null);
  assert.equal(earlierUnread(inbox(51)), 2);
  assert.equal(
    earlierUnread({
      ...inbox(51),
      unread: 1,
      notifications: inbox(51).notifications.map((n) => ({ ...n, readAt: now })),
    }),
    2,
  );
  const page = { ...inbox(65), unreadBefore: 66, nextUnreadBefore: 16 };
  assert.ok(matchesUnreadPage(page, 66));
  assert.equal(earlierUnread(page), 16);
  assert.ok(!matchesUnreadPage(inbox(65), 66));
  assert.ok(!matchesUnreadPage({ ...page, nextUnreadBefore: 66 }, 66));
  assert.ok(!matchesUnreadPage({ ...page, notifications: page.notifications.toReversed() }, 66));
  assert.ok(!matchesUnreadPage(acknowledgeOne(page, 'id-62', now), 66));
  const last = { ...inbox(15), unreadBefore: 16, nextUnreadBefore: null };
  assert.ok(matchesUnreadPage(last, 16));
  assert.equal(earlierUnread(last), null);
  assert.ok(matchesUnreadPage({ ...last, notifications: [] }, 16));
});

test('单条回执只扣一次未读总数，不影响其他通知和新到消息', () => {
  const before = inbox(80);
  const after = acknowledgeOne(before, 'id-65', now);
  assert.equal(after.unread, 79);
  assert.equal(after.notifications[15].readAt, now);
  assert.equal(before.notifications[15].readAt, null);
  assert.equal(acknowledgeOne(after, 'id-65', 'later'), after);
  assert.equal(acknowledgeOne(after, 'missing', 'later'), after);
});

test('全部已读确认的是点击时的范围，超过 50 条也能准确更新，兼容仅返回变更数', () => {
  const before = inbox(80);
  for (const receipt of [{ read: 80 }, { ...inbox(80), unread: 0 }]) {
    const next = acknowledgeThrough(before, 80, receipt, now);
    assert.equal(next.unread, 0);
    assert.equal(next.notifications.length, 50);
    assert.ok(next.notifications.every((n) => n.readAt === now));
  }
});

test('列表先刷新或回执先返回都保留更新的未读项，迟到的旧回执不替换新列表', () => {
  const observed = inbox(80);
  const later = inbox(82);
  const old = acknowledgeThrough(observed, 80, {}, now);
  for (const [current, receipt] of [
    [observed, later],
    [later, old],
  ]) {
    const next = acknowledgeThrough(current, 80, receipt, now);
    assert.equal(next.cursor, 82);
    assert.equal(next.unread, 2);
    assert.deepEqual(
      next.notifications.filter((n) => !n.readAt).map((n) => n.seq),
      [82, 81],
    );
  }
});

test('批量回执不撤销同时成功的单条已读，也不低估超过窗口的未读数', () => {
  const current = acknowledgeOne(inbox(82), 'id-81', now);
  const next = acknowledgeThrough(current, 80, inbox(82), 'later');
  assert.equal(next.unread, 1);
  assert.equal(next.notifications[1].readAt, now);
  const many = acknowledgeThrough(current, 80, { ...inbox(140), unread: 60 }, now);
  assert.equal(many.unread, 60);
});

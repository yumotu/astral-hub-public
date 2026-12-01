import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createFocusRadar } from '../server/focus-radar.mjs';
import { createNotifications } from '../server/notifications.mjs';
import { createAccounts } from '../server/accounts.mjs';

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'astral-focus-radar-'));
  const path = join(root, 'radar.sqlite');
  let db, notifications, radar;
  const stop = () => {
    radar?.close();
    notifications?.close();
    db?.close();
  };
  const restart = async () => {
    if (db) stop();
    db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON');
    createAccounts(db);
    notifications = await createNotifications(db, { root, start: false });
    radar = createFocusRadar(db, { start: false, ...options });
  };
  await restart();
  t.after(async () => {
    stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    restart,
    get db() { return db; },
    get radar() { return radar; },
    publish: (...args) => notifications.publish(...args),
  };
}

test('radar matches only new genuine account notifications and preserves targets and read state after restart', async (t) => {
  let at = Date.parse('2026-11-30T02:00:00Z');
  const f = await fixture(t, { now: () => at });
  const owner = randomUUID(), other = randomUUID();
  const id = randomUUID();
  const seed = { id, title: ' 项目情报 ', keywords: [' Ｍｕｓｅ ', 'Muse', '画布'], source: 'all' };
  f.publish(owner, { kind: 'mail', title: '之前的 Muse', body: '早于规则建立' });
  const rule = f.radar.createRule(owner, seed);
  assert.deepEqual(rule.keywords, ['Muse', '画布']);
  assert.equal(rule.title, '项目情报');
  assert.equal(rule.lastCheckedAt, null);
  assert.deepEqual(f.radar.createRule(owner, seed), rule, 'same create request does not add another rule');
  assert.throws(() => f.radar.createRule(owner, { ...seed, title: '其他标题' }), { status: 409 });

  f.publish(other, { kind: 'mail', title: '隔离 Muse', body: '其他账号' });
  f.publish(owner, { kind: 'plugin', title: 'Muse 未支持来源', body: '不是邮件或助手事项' });
  f.publish(owner, { kind: 'mail', title: '标题包含项目情报', body: '规则标题不参与匹配' });
  const target = { type: 'mail', mailbox: 'INBOX', uid: 1, revision: 'a'.repeat(64), uidValidity: '123' };
  const mail = f.publish(owner, { kind: 'mail', title: '收到新邮件', body: 'ＭＵＳＥ 设计进展 · 专案组', target }, 'journey-test-mail');
  assert.equal(f.publish(owner, { kind: 'mail', title: '收到新邮件', body: 'Muse 更新' }, 'journey-test-mail').id, mail.id);
  const conversationId = randomUUID(), taskId = randomUUID();
  f.publish(owner, { kind: 'input', title: '助手需要画布数据', body: '等待上传', conversationId, taskId });

  const first = f.radar.scan(owner);
  assert.equal(first.rules[0].lastCheckedAt, new Date(at).toISOString());
  assert.equal(first.items.length, 2);
  assert.deepEqual(first.items[0].target, { type: 'assistant', conversationId, taskId });
  assert.equal(first.items[1].title, 'ＭＵＳＥ 设计进展');
  assert.equal(first.items[1].summary, '专案组');
  assert.equal(first.items[1].matchedKeyword, 'Muse');
  assert.deepEqual(first.items[1].target, target);
  assert.deepEqual(f.radar.scan(other), { rules: [], items: [] });
  assert.equal(f.radar.unreadCount(owner), 2);
  assert.equal(f.radar.unreadCount(other), 0);
  assert.throws(() => f.radar.updateItem(other, first.items[1].id, { read: true }), { status: 404 });

  const marked = f.radar.updateItem(owner, first.items[1].id, { read: true, saved: true });
  assert.equal(marked.readAt, new Date(at).toISOString());
  assert.equal(marked.savedAt, marked.readAt);
  at += 1000;
  assert.deepEqual(f.radar.updateItem(owner, marked.id, { read: true, saved: true }), marked, 'idempotent marks preserve their time');
  assert.equal(f.radar.unreadCount(owner), 1);
  await f.restart();
  const resumed = f.radar.scan(owner);
  assert.deepEqual(resumed.items, [first.items[0], marked]);
  assert.equal(f.radar.unreadCount(owner), 1);
});

test('changes to rule filters and resuming paused rules start from the live notification cursor', async (t) => {
  const f = await fixture(t);
  const owner = randomUUID(), other = randomUUID(), id = randomUUID();
  f.radar.createRule(owner, { id, title: '资料', keywords: ['Muse'], source: 'mail' });
  f.publish(owner, { kind: 'mail', title: 'Muse 正常', body: '' });
  assert.equal(f.radar.scan(owner).items.length, 1);
  const disabled = f.radar.updateRule(owner, id, { revision: 0, enabled: false });
  assert.equal(disabled.enabled, false);
  f.publish(owner, { kind: 'mail', title: 'Muse 停用期间', body: '' });
  f.radar.updateRule(owner, id, { revision: disabled.revision, enabled: true });
  assert.equal(f.radar.scan(owner).items.length, 1);
  assert.throws(() => f.radar.updateRule(owner, id, { revision: 0, title: '冲突' }), { status: 409 });
  assert.throws(() => f.radar.updateRule(other, id, { revision: 2, title: '越权' }), { status: 404 });

  f.publish(owner, { kind: 'input', title: '在更改规则前发布的 canvas', body: '' });
  const edited = f.radar.updateRule(owner, id, { revision: 2, source: 'assistant', keywords: ['canvas'] });
  assert.equal(edited.revision, 3);
  f.publish(owner, { kind: 'mail', title: '来源已排除 canvas', body: '' });
  f.publish(owner, { kind: 'completed', title: 'canvas 已完成', body: '' });
  f.publish(owner, { kind: 'error', title: '另一个事项', body: 'canvas 执行失败' });
  const { items } = f.radar.scan(owner);
  assert.deepEqual(items.map((item) => item.title), ['另一个事项', 'canvas 已完成', 'Muse 正常']);
});

test('bounded background worker advances persisted cursor, skips malformed source records, and does not pair across accounts', async (t) => {
  const f = await fixture(t, { start: true, intervalMs: 10 });
  const owner = randomUUID(), other = randomUUID();
  f.radar.createRule(owner, { id: randomUUID(), title: '主题', keywords: ['Canvas'], source: 'all' });
  f.radar.createRule(other, { id: randomUUID(), title: '主题', keywords: ['Canvas'], source: 'all' });
  f.db.prepare('INSERT INTO app_notifications(owner,id,dedupe,payload,created_at) VALUES (?,?,?,?,?)')
    .run(owner, randomUUID(), 'broken', '<not-json>', new Date().toISOString());
  for (let i = 0; i < 101; i++)
    f.publish(owner, { kind: 'mail', title: 'Canvas 动态 ' + i, body: '' }, 'focus-bound-' + i);
  const end = Date.now() + 3500;
  while (f.radar.unreadCount(owner) < 101 && Date.now() < end) await delay(20);
  assert.equal(f.radar.unreadCount(owner), 101);
  assert.equal(f.radar.unreadCount(other), 0);
  assert.equal(f.radar.snapshot(owner).items[0].title, 'Canvas 动态 100');
  assert.equal(f.db.prepare('SELECT cursor FROM focus_radar_rules WHERE owner=?').get(owner).cursor,
    f.db.prepare('SELECT MAX(seq) AS seq FROM app_notifications WHERE owner=?').get(owner).seq);
});

test('HTTP route contract is account authenticated and rejects empty or oversized mutation input', async (t) => {
  const f = await fixture(t);
  const actor = { id: randomUUID() };
  async function request(path, method = 'GET', input, who = actor) {
    let result;
    const handled = await f.radar.handle(
      { method },
      new URL('http://example.com' + path),
      (status, body) => { result = { status, body }; },
      who,
      (_req, options) => {
        assert.equal(options.maxBytes, 8192);
        return input;
      },
    );
    return { handled, ...result };
  }
  assert.equal((await request('/api/plugins')).handled, false);
  await assert.rejects(request('/api/focus-radar/unread', 'GET', null, null), { status: 401 });
  assert.deepEqual((await request('/api/focus-radar')).body, { rules: [], items: [] });
  const { status, body: { rule } } = await request('/api/focus-radar/rules', 'POST', {
    id: randomUUID(), title: '工作流', keywords: ['构建'], source: 'assistant',
  });
  assert.equal(status, 201);
  await assert.rejects(request('/api/focus-radar/rules/' + rule.id, 'PATCH', { revision: 0 }));
  await assert.rejects(request('/api/focus-radar/rules', 'POST', { id: randomUUID(), title: '空', keywords: [], source: 'all' }));
  await assert.rejects(request('/api/focus-radar/rules/' + rule.id, 'PATCH', { revision: 0, title: 'x'.repeat(81) }));
  await assert.rejects(request('/api/focus-radar/scan', 'POST', { owner: randomUUID() }));
  f.publish(actor.id, { kind: 'completed', title: '构建通过', body: '完成' });
  const scan = await request('/api/focus-radar/scan', 'POST', {});
  assert.equal(scan.status, 200);
  assert.equal(scan.body.items.length, 1);
  assert.deepEqual((await request('/api/focus-radar/unread')).body, { unreadCount: 1 });
  const changed = await request('/api/focus-radar/items/' + scan.body.items[0].id, 'PATCH', { read: true });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.item.title, '构建通过');
  assert.deepEqual((await request('/api/focus-radar/unread')).body, { unreadCount: 0 });
});

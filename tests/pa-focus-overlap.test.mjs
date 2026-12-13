import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPersonalAgenda } from '../server/personal-agenda.mjs';
import { focusNotes } from '../shared/pa-focus-time.mjs';
import {
  checkFocusMove,
  focusScheduleChanged,
  moveDigest,
  moveIdentity,
} from '../shared/pa-focus-overlap.mjs';

const date = '2030-05-31';
const event = (time, length, fields = {}) => ({
  kind: 'event',
  id: randomUUID(),
  title: '合成活动',
  date,
  time,
  notes: length ? focusNotes(length) : '',
  ...fields,
});
const timed = (time, length, fields) => ({ ...event(time, length, fields), revision: 1 });

test('只核对已定时的专注改期，排除自己、待办和已完成项，首尾相接不算重叠', () => {
  const original = timed('08:10', 15);
  const draft = { ...original, time: '08:15' };
  assert.equal(focusScheduleChanged(original, draft), true);
  for (const other of [
    { ...original, notes: original.notes + '\n补充' },
    { ...original, time: null },
    { ...draft, notes: '' },
    { ...draft, kind: 'todo' },
  ]) {
    assert.equal(focusScheduleChanged(original, other), false);
  }
  assert.equal(focusScheduleChanged({ ...original, time: null }, original), true);
  const rows = [
    original,
    timed('08:00', 15),
    timed('08:30', 30),
    timed('08:20', 30, { kind: 'todo' }),
    timed('08:15', 30, { done: true }),
    timed(null, 0),
  ];
  const check = checkFocusMove(rows, draft);
  assert.deepEqual(check.hits, []);
  assert.equal(check.unscheduled, 1);
  assert.equal(check.next, null);
});
test('合并相邻忙段，跳过短空隙，显式标记估计，保留同名不同条目', () => {
  const draft = timed('08:15', 20);
  const a = timed('08:05', 0),
    b = timed('08:20', 10),
    c = timed('09:15', 0, { title: '核对 20 分钟' });
  const check = checkFocusMove([b, c, a], draft);
  assert.equal(check.next, '09:35');
  assert.deepEqual(
    check.hits.map((h) => [h.id, h.cost, h.estimated]),
    [
      [a.id, 60, true],
      [b.id, 10, false],
    ],
  );
  assert.deepEqual(check.proof, [
    [a.id, 1],
    [b.id, 1],
  ]);
  assert.equal(checkFocusMove([a], timed('09:05', 20)).hits.length, 0);
});
test('跨月两侧都发现重叠，日期按墙上时间处理，绝不自动挪到第二天', () => {
  const a = timed('23:55', 15);
  const b = timed('00:00', 15, { date: '2030-06-01' });
  assert.deepEqual(checkFocusMove([b], a).proof, [[b.id, 1]]);
  assert.equal(checkFocusMove([b], a).next, null);
  assert.equal(checkFocusMove([a], b).next, '00:10');
  const prev = timed('23:59', 1, { date: '2030-05-30' });
  assert.deepEqual(checkFocusMove([prev], timed('00:00', 15)).hits, []);
  const blocked = timed('23:00', 45);
  assert.equal(checkFocusMove([blocked], timed('23:30', 15)).next, '23:45');
  assert.equal(checkFocusMove([blocked], timed('23:30', 16)).next, null);
});

test('真实 PATCH 核对账号、目标修订和重叠清单，失效确认、另一端插入或移除均不写', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const agenda = createPersonalAgenda(db);
  const owner = randomUUID(),
    other = randomUUID();
  const a = agenda.create(owner, event('08:00', 15));
  const b = agenda.create(owner, event('00:00', 15, { date: '2030-06-01' }));
  const foreign = agenda.create(other, event('23:55', 15));
  const move = { revision: a.revision, time: '23:55' };
  const url = new URL('http://localhost/api/superagent/agenda/' + a.id);
  async function patch(proof, target = { ...a, ...move }) {
    let out;
    await agenda.handle(
      { method: 'PATCH' },
      url,
      (status, body) => {
        out = { status, body };
      },
      { id: owner },
      async (_, limits) => {
        assert.equal(limits.maxBytes, 12000);
        return { ...move, focusOverlaps: await moveDigest(moveIdentity(target, proof)) };
      },
    );
    return out;
  }
  async function reject(proof) {
    const res = await patch(proof);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'AGENDA_FOCUS_CHANGED');
    assert.deepEqual(
      agenda.list(owner).find((r) => r.id === a.id),
      a,
    );
    assert.equal(db.isTransaction, false);
  }
  await reject([]);
  await reject([[foreign.id, 1]]);
  const old = [[b.id, 1]];
  assert.equal((await patch(old, { ...a, time: '23:56' })).body.code, 'AGENDA_FOCUS_CHANGED');
  agenda.update(owner, b.id, { revision: 1, title: '新安排' });
  await reject(old);
  const c = agenda.create(owner, event('23:58', 15));
  await reject([[b.id, 2]]);
  agenda.archive(owner, c.id, { revision: 1 });
  await reject([
    [c.id, 1],
    [b.id, 2],
  ]);
  const accepted = await patch([[b.id, 2]]);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.item.revision, 2);
  assert.equal(accepted.body.item.time, move.time);
  await assert.rejects(() => patch([[b.id, 2]]), { status: 409 });
  assert.equal(db.isTransaction, false);
  assert.equal(agenda.list(other).length, 1);
  // Legacy clients still use the existing revision-only API.
  assert.equal(agenda.update(owner, a.id, { revision: 2, time: '10:00' }).revision, 3);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calendarData,
  timeRequest,
  solveDay,
  minutes,
  wallTime,
} from '../shared/pa-day-planner.mjs';

const local = { date: '2030-01-02', time: '09:03:00' };
const date = local.date;
const todo = (id, title, time = null) => ({ id, title, time, kind: 'todo', date, revision: 1 });
const event = (id, title, time) => ({ ...todo(id, title, time), kind: 'event' });

test('A follow-up edits the prior budget, not the period, and never mutates the earlier proposal', () => {
  const a = timeRequest('今天下午有４０分钟', local);
  const b = timeRequest('换成20分钟', local, a);
  assert.deepEqual([a.date, a.start, a.end, a.budget], [date, 780, 1080, 40]);
  assert.deepEqual(b, { ...a, budget: 20 });
  assert.equal(timeRequest('明天下午1.5小时', local).budget, 90);
  assert.equal(timeRequest('明天', local).date, '2030-01-03');
  assert.throws(() => timeRequest('23:00–02:00', local, null, { budget: -2 }));
  assert.throws(() => timeRequest('13:55 到 13:20', local));
  assert.throws(() => timeRequest('900分钟', local));
  const a1 = calendarData(
    [todo('a', '先交报告 20分钟', '14:00'), todo('b', '准备开会 20分钟')],
    date,
  );
  const before = solveDay(a, local, a1),
    after = solveDay(b, local, a1);
  assert.equal(before.used, 40);
  assert.equal(after.used, 20);
  assert.equal(after.deferred.length, 1);
  assert.deepEqual(
    before.slots.map((x) => x.id),
    ['a', 'b'],
  );
});

test('Two gaps do not hold one long job, but a shorter job on each side fits', () => {
  const range = timeRequest('13:00-14:00 共30分钟', local);
  const cal = calendarData(
    [
      event('fixed', '会议30分钟', '13:15'),
      todo('a', '读报告30分钟'),
      todo('b', '记笔记15分钟'),
      todo('c', '回电15分钟'),
      event('off', '全天外出', null),
    ],
    date,
  );
  const result = solveDay(range, local, cal);
  assert.deepEqual(
    result.slots.map((t) => [t.start, t.end]),
    [
      ['13:00', '13:15'],
      ['13:45', '14:00'],
    ],
  );
  assert.equal(result.deferred[0].why, '没有足够长的连续空档');
  assert.equal(result.allDay[0].id, 'off');
  assert.equal(result.blocked[0].estimated, false);
});

test('No phantom free time, completed work or past starts. Uncertain durations stay explicit.', () => {
  const req = timeRequest('安排上午', local);
  const cal = calendarData(
    [
      todo('a', '准备茶点'),
      event('b', '电话', '09:20'),
      { ...todo('c', '已完成'), done: true },
      { ...todo('d', '下周再说'), date: '2030-01-10' },
    ],
    date,
  );
  const s = solveDay(req, local, cal);
  assert.equal(s.slots.length, 1);
  assert.equal(s.slots[0].start, '10:20');
  assert.equal(s.slots[0].estimated, true);
  assert.equal(s.blocked[0].estimated, true);
  assert.ok(solveDay(req, { ...local, time: '12:00' }, cal).elapsed);
});

test('Check optimal weight against exhaustive search including interleaved deadlines', () => {
  let seed = 721;
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
  for (let trial = 0; trial < 72; trial++) {
    const req = timeRequest('13:00 到 15:00', local, null, { budget: 25 + random(16) * 5 });
    const tasks = Array.from({ length: 6 }, (_, i) => ({
      kind: 'agenda',
      id: String(i),
      cost: 5 + random(7) * 5,
      deadline: i % 2 ? null : 790 + random(22) * 5,
      priority: 1 + random(45),
    }));
    const blocks = [
      { start: 800 + random(4) * 5, end: 830 },
      { start: 850, end: 865 },
    ];
    const visit = (at, used, left) => {
      let best = 0;
      for (const t of left) {
        if (used + t.cost > req.budget) continue;
        for (let k = at; k + t.cost <= Math.min(req.end, t.deadline ?? req.end); k += 5) {
          if (blocks.some((b) => b.start < k + t.cost && k < b.end)) continue;
          best = Math.max(
            best,
            t.priority +
              visit(
                k + t.cost,
                used + t.cost,
                left.filter((x) => x !== t),
              ),
          );
          break;
        }
      }
      return best;
    };
    const result = solveDay(req, local, { tasks, blocks, allDay: [] });
    assert.equal(
      result.slots.reduce((n, t) => n + t.priority, 0),
      visit(req.start, 0, tasks),
    );
    assert.equal(
      result.slots.reduce((n, t) => n + t.cost, 0),
      result.used,
    );
    assert.ok(result.used <= req.budget);
    for (const [i, t] of result.slots.entries()) {
      assert.ok(minutes(t.end) <= Math.min(req.end, t.deadline ?? req.end));
      assert.equal(t.end, wallTime(minutes(t.start) + t.cost));
      assert.ok(!i || result.slots[i - 1].end <= t.start);
    }
  }
});

test('Reject ambiguous dates and malformed clocks instead of planning in the wrong window', () => {
  assert.deepEqual(timeRequest('明早半小时', local), {
    date: '2030-01-03',
    start: 480,
    end: 720,
    budget: 30,
  });
  assert.equal(timeRequest('明晚 15 分钟', local).date, '2030-01-03');
  assert.equal(timeRequest('tomorrow afternoon, 40 min', local).start, 780);
  for (const goal of [
    '下周三 40分钟',
    '明天还是今天',
    '25:40-26:30',
    '-30分钟',
    '负 50 分钟',
    '下午三点',
    '1小时30分钟',
    '9:00-10:00 或 15:00-16:00',
    '23:00–02:00',
  ])
    assert.throws(() => timeRequest(goal, local), RangeError, goal);
});
test('Yesterday cross-midnight events constrain today, generated focus events keep exact duration', () => {
  const c = calendarData(
    [
      { ...event('a', '驻场 10小时', '23:30'), date: '2030-01-01' },
      todo('b', '任务 半小时'),
      { ...event('c', '专注 60分钟', '09:30'), notes: '星屿专注时段 · 20 分钟' },
    ],
    date,
  );
  const result = solveDay(timeRequest('今天上午', local), local, c);
  assert.deepEqual(
    result.blocked.map((t) => [t.start, t.end]),
    [
      ['00:00', '09:30'],
      ['09:30', '09:50'],
    ],
  );
  assert.deepEqual(
    result.slots.map((t) => [t.start, t.end]),
    [['09:50', '10:20']],
  );
});

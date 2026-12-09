import assert from 'node:assert/strict';
import test from 'node:test';
import { agendaReminderWindow, agendaReminders, planAgendaReminders } from '../shared/agenda-reminders.mjs';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n, fields = {}) => ({ id: id(n), kind: 'todo', title: `事项 ${n}`, date: '2026-12-08', time: '10:00', done: false, revision: 1, ...fields });
const now = new Date(2026, 11, 8, 9, 0);

test('未来七个本地日历日只登记未完成且还未到期的定时事项', () => {
  const result = agendaReminders([
    item(1), item(2, { time: '09:00' }), item(3, { time: '08:59' }),
    item(4, { date: null, time: null }), item(5, { time: null }),
    item(6, { done: true }), item(7, { date: '2026-12-14', time: '23:59' }),
    item(8, { date: '2026-12-15', time: '00:00' }), item(9, { kind: 'event' }),
  ], now);
  assert.deepEqual([...result.keys()], [id(1), id(7), id(9)]);
  assert.equal(result.get(id(1)).at, new Date(2026, 11, 8, 10, 0).getTime());
  assert.equal(agendaReminderWindow(now).end, new Date(2026, 11, 15).getTime());
});

test('无效数据不能作为空日程同步，避免误删提醒', () => {
  assert.throws(() => agendaReminders([item(1), item(2, { time: '25:00' })], now));
  assert.throws(() => agendaReminders([item(1), item(1)], now));
});

test('差异规则识别新增、编辑、完成或归档，并且幂等', () => {
  const old = agendaReminders([item(1), item(2), item(3)], now);
  const next = agendaReminders([item(1), item(2, { time: '11:30', revision: 2 }), item(4)], now);
  const plan = planAgendaReminders(next, old);
  assert.deepEqual(plan.add.map((value) => value.id), [id(4)]);
  assert.deepEqual(plan.update.map((value) => value.id), [id(2)]);
  assert.deepEqual(plan.remove.map((value) => value.id), [id(3)]);
  assert.deepEqual(planAgendaReminders(next, next), { add: [], update: [], remove: [] });
});

test('本地不存在的夏令时刻不被悄悄变成其他时间', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const beforeJump = new Date(2026, 2, 7, 12);
    assert.throws(() => agendaReminders([item(1, { date: '2026-03-08', time: '02:30' })], beforeJump), /当前时区不存在/);
    const result = agendaReminders([item(2, { date: '2026-03-08', time: '03:30' })], beforeJump);
    assert.deepEqual([...result.keys()], [id(2)]);
    assert.equal(agendaReminderWindow(beforeJump).end, new Date(2026, 2, 14).getTime());
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

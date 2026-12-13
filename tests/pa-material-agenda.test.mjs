import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agendaWindow, readAgendaItems } from '../web/src/pa-material-agenda.ts';

const day = '2031-12-31';
test('Reject broken lists rather than presenting false absences, and retain only the drawer fields', () => {
  const entry = row('first', '08:00');
  assert.deepEqual(readAgendaItems([{ ...entry, notes: '正文不需要出现在资料里' }]), [entry]);
  for (const invalid of [
    null,
    [null],
    [entry, entry],
    [{ ...entry, date: '2031-02-29' }],
    [{ ...entry, time: '24:00' }],
    [{ ...entry, title: [] }],
    [{ ...entry, kind: 'unknown' }],
  ]) {
    assert.throws(() => readAgendaItems(invalid));
  }
});
const now = new Date(2031, 11, 31, 14, 0, 59);
const row = (id, time, kind = 'event', date = day) => ({
  id,
  title: id,
  time,
  date,
  kind,
  done: false,
});
const ids = (items) => items.map((item) => item.id);

test('The next timed item survives five earlier starts, floating items, and completed todos', () => {
  const earlier = Array.from({ length: 5 }, (_, i) => row('e' + i, '10:0' + i));
  const floating = Array.from({ length: 6 }, (_, i) => row('f' + i, null));
  const items = [
    ...earlier,
    ...floating,
    row('next', '14:01'),
    row('now', '14:00', 'todo'),
    row('tomorrow', '00:00', 'event', '2032-01-01'),
    { ...row('done', '14:00', 'todo'), done: true },
  ];
  const snapshot = structuredClone(items);
  const result = agendaWindow(items, [], now);
  assert.equal(result.next.id, 'now');
  assert.deepEqual(ids(result.upcoming), ['now', 'next', 'tomorrow']);
  assert.deepEqual(ids(result.earlier), ['e4', 'e3', 'e2', 'e1', 'e0']);
  assert.deepEqual(ids(result.today), ids(floating));
  assert.deepEqual(items, snapshot);
});
test('Only unfinished todos are overdue; local midnight moves date-only todos without assigning an invented time', () => {
  const items = [
    row('no date', null, 'todo', null),
    row('today', null, 'todo'),
    row('yesterday', null, 'todo', '2031-12-30'),
    row('old event', '11:45', 'event', '2031-12-30'),
    row('past', '13:59', 'todo'),
    row('start', '14:00'),
    row('new year', null, 'event', '2032-01-01'),
    row('after', '00:01', 'event', '2032-01-01'),
  ];
  const view = agendaWindow(items, [], now);
  assert.deepEqual(ids(view.overdue), ['past', 'yesterday']);
  assert.deepEqual(ids(view.undated), ['no date']);
  assert.deepEqual(ids(view.today), ['today']);
  assert.deepEqual(ids(view.upcoming), ['start', 'new year', 'after']);
  assert.equal(agendaWindow(items, [], new Date(2031, 11, 31, 23, 59)).next.id, 'after');
  assert.deepEqual(ids(agendaWindow(items, [], new Date(2031, 11, 31, 14, 1)).earlier), ['start']);
  const midnight = agendaWindow(items, [], new Date(2032, 0, 1, 0, 0));
  assert.deepEqual(ids(midnight.today), ['new year']);
  assert.deepEqual(ids(midnight.overdue), ['today', 'past', 'yesterday']);
  assert.deepEqual(ids(midnight.upcoming), ['after']);
  assert.deepEqual(midnight.earlier, []);
});
test('Plan receipts stay bound to unique source IDs, separate from same-title records, even when missing or completed', () => {
  const items = [
    row('b', '15:00'),
    row('a', '15:00'),
    row('old', '10:00'),
    { ...row('done', '11:00', 'todo'), done: true },
  ].map((item) => ({ ...item, title: '同名' }));
  const view = agendaWindow(items, ['a', 'old', 'deleted', 'done', 'a'], now);
  assert.equal(view.next.id, 'a');
  assert.deepEqual(ids(view.own), ['a', 'old', 'done']);
  assert.equal(view.missing, 1);
  assert.deepEqual(ids(view.upcoming), ['b']);
  assert.deepEqual(view.earlier, []);
  assert.deepEqual(ids(agendaWindow(items, [], now).upcoming), ['a', 'b']);
});
test('A missing receipt never becomes a placeholder event; floating dates do not invent a next start', () => {
  const result = agendaWindow([row('later', null, 'todo', '2032-01-01')], ['missing'], now);
  assert.equal(result.missing, 1);
  assert.equal(result.next, undefined);
  assert.deepEqual(result.own, []);
  assert.deepEqual(ids(result.upcoming), ['later']);
});

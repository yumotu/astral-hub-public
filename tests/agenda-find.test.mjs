import assert from 'node:assert/strict';
import test from 'node:test';
import { findAgenda } from '../web/src/agenda-find.ts';

const today = '2032-06-01';
const row = (id, date, done = false) => ({
  id, date, done, kind: date ? 'event' : 'todo', time: date ? '08:30' : null, title: '读书会', notes: 'ＡＢＣ 小组',
});
const ids = list => list.map(item => item.id);

test('local agenda lookup combines normalized words across title, notes, date and time without index or ID matches', () => {
  const entries = [row('internal', '2032-07-01'), row('b', '2032-08-01'), row('c', null)];
  assert.deepEqual(ids(findAgenda(entries, '  读书会   abc ２０３２-０８ 08:30', false, today)), ['b']);
  assert.deepEqual(findAgenda(entries, 'internal', false, today), []);
  assert.deepEqual(findAgenda(entries, 'null', false, today), []);
  assert.deepEqual(findAgenda([], '', false, today), []);
});

test('agenda lookup prioritizes upcoming, unscheduled and recent past items and keeps equal-title IDs separate', () => {
  const items = [
    row('done', today, true), row('old', '2025-01-01'), row('soon', '2032-06-02'),
    row('b', today), row('a', today), row('recent', '2032-05-31'), row('later', null),
  ];
  const original = structuredClone(items);
  const open = ['a', 'b', 'soon', 'later', 'recent', 'old'];
  assert.deepEqual(ids(findAgenda(items, '', true, today)), open);
  assert.deepEqual(ids(findAgenda(items, '读书会', false, today)), [...open, 'done']);
  assert.deepEqual(items, original);
});

test('agenda lookup retains a match at the account limit, including the end of long notes', () => {
  const items = Array.from({ length: 500 }, (_, i) => row(String(i), null));
  items[499].notes = '文'.repeat(1998) + '结尾';
  assert.deepEqual(ids(findAgenda(items, '结尾', true, today)), ['499']);
  assert.equal(findAgenda(items, '', false, today).length, 500);
});

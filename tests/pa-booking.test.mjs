import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingNote, validReceipt, needsReceiptCheck } from '../web/src/pa-booking.ts';

const date = '2030-01-02',
  time = '13:45';
const first = { id: 'one', title: '同名', date, time, revision: 1, original: { date, time } };
const second = { ...first, id: 'two' };
const archived = { id: 'gone', archived: true, original: { date, time } };
const receipt = {
  ids: ['one', 'two', 'gone'],
  items: [first, second, archived],
  positions: [2, 3, 1],
};

test('Booking notes compare the bound original, including date-only changes and missing clock times', () => {
  assert.equal(bookingNote(first), '');
  assert.equal(bookingNote(first, { ...second, time: null }), '');
  assert.equal(bookingNote(first, { ...first, revision: 3 }), '已编辑 · 时间未变');
  const moved = { label: '已改期', original: first.original };
  assert.deepEqual(bookingNote(first, { ...first, date: '2030-01-03' }), moved);
  assert.deepEqual(bookingNote(first, { ...first, time: '14:45' }), moved);
  assert.deepEqual(bookingNote(first, { ...first, time: null }), {
    label: '已撤去定时',
    original: first.original,
  });
  assert.deepEqual(bookingNote(archived), { label: '', original: first.original });
  assert.equal(bookingNote({ ...first, original: undefined }), '原时刻未记录');
});
test('Receipt identity and slot ordering must be verified before linking to a calendar entry', () => {
  assert.ok(validReceipt(receipt, date));
  assert.ok(
    validReceipt({ ids: ['one'], items: [{ ...first, original: undefined, time: null }] }, date),
  );
  for (const patch of [
    { items: undefined },
    { items: [first, second] },
    { items: [second, first, archived] },
    { positions: [1, 1, 2] },
    { positions: [1] },
    { ids: ['one', 'one', 'gone'] },
    { items: [{ ...first, original: { date: '2030-01-12', time } }, second, archived] },
    { items: [{ ...first, time: '25:20' }, second, archived] },
    { items: [{ ...first, date: '2030-02-29' }, second, archived] },
  ])
    assert.equal(validReceipt({ ...receipt, ...patch }, date), false);
});
test('Drawer detects edits by ID, ignores list order and never classifies an absent row as archived', () => {
  assert.equal(needsReceiptCheck(receipt, [second, first]), false);
  assert.equal(needsReceiptCheck(receipt, [second]), true);
  assert.equal(first.archived, undefined);
  for (const patch of [{ date: '2030-01-03' }, { time: null }, { revision: 2 }, { title: '变更' }])
    assert.equal(needsReceiptCheck(receipt, [second, { ...first, ...patch }]), true);
});

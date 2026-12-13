import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarBatch, currentReceipt } from '../shared/pa-execution.mjs';
import { calendarData } from '../shared/pa-day-planner.mjs';
import { agendaCalendarEvents, planAgendaCalendarSync } from '../shared/agenda-calendar.mjs';
import { agendaCalendarText } from '../web/src/agenda-calendar-export.ts';
import { readAgendaItems } from '../web/src/pa-material-agenda.ts';
import { itemDraft, mergeAgendaDraft } from '../web/src/agenda-draft.ts';
import { focusRange, focusMemo, displayNotes } from '../shared/pa-focus-time.mjs';

const date = '2028-02-29';
const id = 'bb607176-7512-4129-937c-29e528424703';
const at = new Date(2028, 1, 29, 12);
const [created] = calendarBatch(
  { date },
  { date: '2028-02-28' },
  {
    slots: [{ title: '同名会议 90分钟', start: '08:00', end: '08:15', cost: 15 }],
    allDay: [],
    blocked: [],
  },
  () => id,
);
const row = { ...created, time: '17:45', revision: 2, done: false, createdAt: at.toISOString() };
const old =
  '星屿专注时段 · 15 分钟\n到 08:15 结束。原事项仍需自行处理。\n自带纸笔，到 09:00 结束。';
const phone = (event, includeNotes = false) =>
  agendaCalendarEvents([event], { includeNotes, reminderMinutes: null }, at).get(id);

test('Only a complete generated prefix can be removed, preserving the entire handwritten suffix', () => {
  for (const notes of [
    '到 08:15 结束。原事项仍需自行处理。',
    '星屿专注时段 · 15 分钟\n到 08:15 结束。这是我写的。',
    old.replace('原事项仍需自行处理。\n', '原事项仍需自行处理。请注意\n'),
    old.replace('08:15', '27:15'),
    old.replace('15 分钟', '0 分钟'),
  ]) {
    assert.equal(displayNotes({ ...row, notes }), notes);
    assert.equal(focusMemo({ ...row, notes }), undefined);
  }
  const crlf = old.replaceAll('\n', '\r\n') + '\r\n到 08:15 结束。';
  const memo = focusMemo({ ...row, notes: crlf });
  assert.equal(memo.body, '自带纸笔，到 09:00 结束。\r\n到 08:15 结束。');
  assert.equal(memo.withBody(memo.body), crlf);
  assert.equal(memo.withoutEnd, crlf.replace('到 08:15 结束。', ''));
  assert.equal(focusMemo({ ...row, kind: 'todo', notes: old }), undefined);
  assert.equal(focusRange('23:45', 15), '23:45–次日 00:00 · 15 分钟');
  assert.equal(focusRange('23:55', 15), '23:55–次日 00:10 · 15 分钟');
  assert.equal(focusRange('23:55', 15, { compact: true }), '23:55–次日 00:10');
  assert.equal(focusRange(null, 15), '未定时 · 15 分钟');
});

test('Removing only a machine hint does not overwrite a remote memo after a revision conflict', () => {
  const source = { ...row, notes: old };
  const draft = { ...itemDraft(source), notes: displayNotes(source), time: '18:40' };
  const remote = { ...source, revision: 3, notes: old + '\n另一端的补充' };
  const merged = mergeAgendaDraft(draft, remote);
  assert.equal(merged.notes, displayNotes(remote));
  assert.equal(merged.time, '18:40');
  assert.equal(merged.revision, 3);
  assert.equal(mergeAgendaDraft(draft, { ...remote, notes: '已转为手写' }).notes, '已转为手写');
});

test('A shifted focus event derives its end from the agreed effort, never a static end or the title', () => {
  const block = calendarData([row], date).blocks[0];
  assert.deepEqual([block.start, block.end, block.estimated], [1065, 1080, false]);
  assert.doesNotMatch(created.notes, /08:15/);
  const item = currentReceipt({ receipt: { ids: [id] }, request: { date } }, new Map([[id, row]]))
    .items[0];
  assert.equal(item.focusMinutes, 15);
  const [material] = readAgendaItems([{ ...row, notes: old }]);
  assert.equal(material.focusMinutes, 15);
  for (const value of [item, material]) assert.ok(!('notes' in value));
});

test('Device projection keeps focus duration, original privacy choice and prior manual deletions', () => {
  const event = { ...row, notes: old };
  const quiet = phone(event);
  assert.equal(quiet.end - quiet.begin, 900000);
  assert.equal(quiet.notes, '');
  const shared = phone(event, true);
  assert.doesNotMatch(shared.notes, /08:15/);
  assert.match(shared.notes, /自带纸笔，到 09:00 结束。/);
  // Preserve existing mappings and tombstones until an explicit agenda/settings change.
  const hidden = { [id]: JSON.stringify([event.revision, old, null]) };
  const plan = planAgendaCalendarSync(new Map([[id, shared]]), { mapping: {}, hidden }, []);
  assert.deepEqual(plan.insert, []);
  assert.equal(event.notes, old);
  for (const fields of [
    { kind: 'todo' },
    { notes: '普通会议 15分钟' },
    { notes: '星屿专注时段 · 0 分钟' },
  ]) {
    const regular = phone({ ...row, ...fields });
    assert.equal(regular.end - regular.begin, 3600000);
  }
  const floating = phone({ ...event, time: null });
  assert.equal(floating.allDay, true);
  assert.equal(floating.end - floating.begin, 86400000);
});

test('An exported focus event spans the right minutes past midnight without stale end text or extra notes', async () => {
  const late = { ...row, time: '23:50', notes: old };
  const text = async (event, include = false) =>
    (await agendaCalendarText(event, include, at)).replaceAll('\r\n ', '');
  const file = await text(late);
  assert.match(file, /DTSTART:20280229T235000\r\nDURATION:PT15M\r\n/);
  assert.doesNotMatch(file, /DESCRIPTION|08:15|自带纸笔/);
  const explicit = await text(late, true);
  assert.doesNotMatch(explicit, /08:15/);
  assert.match(explicit, /自带纸笔，到 09:00 结束。/);
  assert.doesNotMatch(await text({ ...late, time: null }, true), /DURATION|08:15/);
  assert.doesNotMatch(await text({ ...late, notes: '会面 12 分钟' }, true), /DURATION/);
  assert.equal(calendarData([late], '2028-03-01').blocks[0].end, 5);
});

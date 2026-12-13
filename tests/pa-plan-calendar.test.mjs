import assert from 'node:assert/strict';
import test from 'node:test';
import { agendaCalendarText, calendarBatchText } from '../web/src/agenda-calendar-export.ts';
import { calendarSnapshot } from '../web/src/pa-plan-calendar.ts';
import { AgendaDrafts } from '../web/src/agenda-draft.ts';
import { currentReceipt } from '../shared/pa-execution.mjs';
import { focusNotes } from '../shared/pa-focus-time.mjs';

const date = '2031-04-28';
const source = {
  id: 'test-plan',
  status: 'confirmed',
  revision: 6,
  request: { date },
  goal: '不能带出原始目标',
  receipt: {
    ids: ['aaa-id', 'bbb-id', 'archived-id'],
    positions: [2, 4, 1],
    starts: { 'aaa-id': '12:15', 'bbb-id': '12:30', 'archived-id': '12:45' },
    continuedBy: 'another-run',
  },
};
const event = {
  id: 'aaa-id',
  kind: 'event',
  title: '合成 · 同名',
  date: '2031-04-29',
  time: '23:55',
  revision: 2,
  notes: focusNotes(15) + '\n私人备注',
  createdAt: '2031-04-26T08:00:00.000Z',
};
const other = { ...event, id: 'bbb-id', time: null };
const items = new Map(
  [event, other, { ...event, id: 'not-in-plan', title: '续排事项' }].map((row) => [row.id, row]),
);
const receipt = currentReceipt(source, items);
const run = { ...source, receipt };
const preview = (state = run, drafts = new AgendaDrafts()) => calendarSnapshot(run, state, drafts);
const unfold = (text) => text.replaceAll('\r\n ', '');

test('一份 iCalendar 仅含当前回执仍有效的日程，单条 UID 不变，改期保留时长，撤去时间显示为全天', async () => {
  const snapshot = preview();
  assert.equal(snapshot.skipped, 1);
  assert.deepEqual(
    snapshot.events.map((e) => e.position),
    [2, 4],
  );
  assert.doesNotMatch(JSON.stringify(snapshot), /私人备注|续排事项|不能带出|another-run/);
  const data = await calendarBatchText(snapshot.events);
  assert.ok(data.endsWith('END:VCALENDAR\r\n'));
  assert.equal(data.match(/BEGIN:VCALENDAR/g).length, 1);
  assert.equal(data.match(/BEGIN:VEVENT/g).length, 2);
  assert.equal(data.match(/END:VEVENT/g).length, 2);
  assert.equal(data.match(/SUMMARY:合成 · 同名/g).length, 2);
  assert.match(data, /DTSTART:20310429T235500\r\nDURATION:PT15M/);
  assert.match(data, /DTSTART;VALUE=DATE:20310429/);
  assert.equal(data.match(/DURATION:/g).length, 1);
  assert.doesNotMatch(data, /DESCRIPTION|aaa-id|bbb-id|archived-id|私人备注|续排事项|another-run/);
  const uids = data.match(/^UID:.+$/gm);
  assert.equal(new Set(uids).size, 2);
  assert.deepEqual(
    uids,
    await Promise.all(
      [event, other].map(async (i) => (await agendaCalendarText(i)).match(/^UID:.+$/m)[0]),
    ),
  );
});

test('一次核对整个回执，跨方案、缺项、错位、旧版本、身份更换、含未决写入或本地草稿均不生成部分文件', () => {
  const [one, two, gone] = receipt.items;
  for (const bad of [
    { ...run, id: 'other' },
    { ...run, status: 'ready' },
    { ...run, revision: 5 },
    { ...run, request: { date: '2031-05-01' } },
    ...[
      { ids: ['aaa-id'] },
      { items: [one, two] },
      { items: [two, one, gone] },
      { positions: [4, 2, 1] },
      ...[
        { revision: 1 },
        { createdAt: '2030-04-26T08:00:00.000Z' },
        { createdAt: undefined },
        { createdAt: 'not-a-date' },
        { date: '2030-02-29' },
        { title: '被替换' },
        { archived: 'true' },
      ].map((change) => ({ items: [{ ...one, ...change }, two, gone] })),
    ].map((delta) => ({ ...run, receipt: { ...receipt, ...delta } })),
  ])
    assert.throws(() => preview(bad));
  const drafts = new AgendaDrafts();
  drafts.entries.set('bbb-id', { pending: false });
  assert.throws(() => preview(run, drafts), /草稿/);
  drafts.entries.clear();
  const done = drafts.beginWrite('aaa-id');
  assert.throws(() => preview(run, drafts), /核对/);
  done();
  drafts.entries.set('different', {});
  assert.equal(preview(run, drafts).events.length, 2);
});

test('全归档有明确空态，改动任何已选条目须重新预览，无效或重复事件不产出文件', async () => {
  const allGone = preview({ ...run, receipt: currentReceipt(source, new Map()) });
  assert.equal(allGone.events.length, 0);
  assert.equal(allGone.skipped, 3);
  await assert.rejects(calendarBatchText([]));
  const changed = new Map(items);
  changed.set(event.id, { ...event, time: '18:00', revision: 3 });
  const revised = preview({ ...run, receipt: currentReceipt(source, changed) });
  assert.notDeepEqual(revised, preview());
  const [entry] = revised.events;
  await assert.rejects(calendarBatchText([entry, entry]));
  await assert.rejects(
    calendarBatchText([entry, { ...entry, id: 'other', title: '控制\u0000字符' }]),
  );
  const title = '晚间记录，'.repeat(18) + '\nATTENDEE:example';
  const text = await calendarBatchText([{ ...entry, title }]);
  assert.ok(text.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
  assert.ok(unfold(text).includes('\\nATTENDEE:example'));
});

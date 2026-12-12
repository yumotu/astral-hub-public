import assert from 'node:assert/strict';
import test from 'node:test';
import { agendaCalendarText, savedCalendarEvent } from '../web/src/agenda-calendar-export.ts';
import { itemDraft } from '../web/src/agenda-draft.ts';

const event = {
  id: 'd6132126-792c-4376-b6b5-f78d9704265b',
  kind: 'event',
  revision: 1,
  done: false,
  title: '研讨,甲;乙\\丙',
  date: '2028-02-29',
  time: '23:59',
  notes: '合成备注',
  createdAt: '2026-02-01T10:12:20.103Z',
  updatedAt: '2026-02-01T10:12:20.103Z',
};
const stamp = new Date('2026-12-31T23:59:59.999Z');
function lines(text) {
  assert.ok(text.endsWith('\r\n'));
  for (const part of text.split('\r\n')) {
    assert.doesNotMatch(part, /[\r\n]/);
    assert.ok(Buffer.byteLength(part) <= 75);
    assert.ok(part.isWellFormed());
  }
  return text.replaceAll('\r\n ', '').split('\r\n');
}

test('one floating event contains only explicit fields plus iCalendar metadata', async () => {
  const data = await agendaCalendarText(
    { ...event, owner: 'synthetic-owner', url: 'https://example.invalid' },
    false,
    stamp,
  );
  const properties = lines(data);
  assert.match(properties[4], /^UID:[0-9a-f]{64}$/);
  assert.deepEqual(properties, [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Astral Hub//Agenda//ZH',
    'BEGIN:VEVENT',
    properties[4],
    'DTSTAMP:20261231T235959Z',
    'DTSTART:20280229T235900',
    'SUMMARY:研讨\\,甲\\;乙\\\\丙',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]);
  assert.ok(!data.includes(event.id));
});

test('date-only events remain one day, including boundaries without an invented end', async () => {
  for (const date of ['0001-01-01', '2028-02-29', '2029-01-01', '9999-12-31']) {
    const properties = lines(
      await agendaCalendarText({ ...event, date, time: null, notes: '' }, true),
    );
    assert.ok(properties.includes('DTSTART;VALUE=DATE:' + date.replaceAll('-', '')));
    assert.ok(!properties.some((p) => /^(DTEND|DURATION|DESCRIPTION|TZID)/.test(p)));
  }
  const midnight = lines(await agendaCalendarText({ ...event, date: '2029-01-01', time: '00:00' }));
  assert.ok(midnight.includes('DTSTART:20290101T000000'));
});

test('folding preserves mixed byte lengths and injected lines remain text', async () => {
  const title = 'a'.repeat(66) + '𠮷' + '争鸣'.repeat(40) + '\r\nATTENDEE:someone';
  const notes = '段落;多,行\\文\r\nBEGIN:VALARM\rEND:VEVENT\n' + '汉字𠮷'.repeat(400);
  const text = await agendaCalendarText({ ...event, title, notes }, true);
  assert.ok(text.includes('\r\n 𠮷'));
  const properties = lines(text);
  assert.equal(properties[7], 'SUMMARY:' + title.replace('\r\n', '\\n'));
  assert.equal(
    properties[8],
    'DESCRIPTION:段落\\;多\\,行\\\\文\\nBEGIN:VALARM\\nEND:VEVENT\\n' + '汉字𠮷'.repeat(400),
  );
  assert.equal(properties.length, 12);
  await assert.rejects(agendaCalendarText({ ...event, title: '异常\u0000内容' }));
});

test('UID survives edits and notes toggles while independent records stay distinct', async () => {
  const uid = async (item) => lines(await agendaCalendarText(item, true))[4];
  const key = lines(await agendaCalendarText(event, false, stamp))[4];
  assert.equal(await uid({ ...event, title: '新名称', date: '2029-01-01', revision: 2 }), key);
  assert.notEqual(await uid({ ...event, id: crypto.randomUUID() }), key);
});

test('new, unsaved, missing, ambiguous and changed records cannot be exported', async () => {
  const draft = itemDraft(event);
  const eligible = (patch = {}, items = [event]) =>
    savedCalendarEvent({ ...draft, ...patch }, items);
  assert.equal(eligible(), event);
  assert.equal(eligible({}, []), undefined);
  assert.equal(eligible({}, [event, event]), undefined);
  for (const patch of [
    { title: event.title + ' ' },
    { time: '' },
    { date: '2028-03-01' },
    { notes: '' },
    { revision: 2 },
    { kind: 'todo' },
    { original: undefined },
    { id: 'wrong-id' },
    { revision: 0 },
  ]) {
    assert.equal(eligible(patch), undefined);
  }
  assert.equal(eligible({}, [{ ...event, revision: 2 }]), undefined);
  assert.equal(eligible({}, [{ ...event, notes: '另一端' }]), undefined);
  for (const patch of [
    { date: '0000-01-01' },
    { date: '2026-02-29' },
    { date: null },
    { time: '24:00' },
    { time: '09:60' },
    { time: '' },
    { kind: 'todo' },
    { revision: 0 },
    { title: '  ' },
    { id: '' },
  ]) {
    const item = { ...event, ...patch };
    assert.equal(savedCalendarEvent(itemDraft(item), [item]), undefined);
    await assert.rejects(agendaCalendarText(item));
  }
});

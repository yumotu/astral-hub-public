import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgendaDrafts, agendaFields, agendaRowEdit, forgetAgenda, itemDraft, matchesDraft, mergeAgendaDraft, rememberAgenda, resumeAgenda,
} from '../web/src/agenda-draft.ts';

const original = { id: 'a', kind: 'event', revision: 1, title: '原名', notes: '原文', date: '2099-11-01', time: '10:00' };
const newer = { ...original, revision: 2, title: '远端新标题', date: '2100-02-14', time: '09:00' };

test('PA restores only edited or unconfirmed drafts from the same workspace and target', () => {
  const a = new AgendaDrafts(), b = new AgendaDrafts();
  const initial = { draft: itemDraft(original), day: original.date, view: 'calendar', pending: false };
  rememberAgenda(a, initial);
  assert.equal(resumeAgenda(a), undefined);
  const edit = { ...initial, draft: { ...initial.draft, notes: '草稿' } };
  rememberAgenda(a, edit);
  const pending = { ...initial, draft: itemDraft({ ...original, id: 'b' }), pending: true };
  rememberAgenda(a, pending);
  assert.equal(resumeAgenda(b, original.id), undefined);
  assert.equal(resumeAgenda(a, 'other'), undefined);
  assert.deepEqual(resumeAgenda(a), pending);
  const reopened = resumeAgenda(a, original.id);
  assert.deepEqual(reopened, edit);
  rememberAgenda(a, reopened);
  forgetAgenda(a, edit.draft);
  assert.deepEqual(resumeAgenda(a), edit);
  forgetAgenda(a, reopened.draft);
  assert.deepEqual(resumeAgenda(a), pending);
  forgetAgenda(a, pending.draft);
  assert.equal(a.entries.size, 0);
});

test('a parked creation survives editing a second item and keeps the right status until saved', () => {
  const store = new AgendaDrafts();
  const labels = [];
  const unsubscribe = store.subscribe(() => labels.push(store.status()));
  const creation = {
    draft: { ...itemDraft(original), revision: 0, original: undefined },
    day: original.date, view: 'calendar', pending: false, parked: true,
  };
  rememberAgenda(store, creation);
  assert.equal(resumeAgenda(store), undefined);
  const other = { ...creation, draft: itemDraft({ ...original, id: 'b' }), parked: false, pending: true };
  rememberAgenda(store, other);
  assert.deepEqual(resumeAgenda(store), other);
  forgetAgenda(store, other.draft);
  assert.equal(store.parked(), creation);
  forgetAgenda(store, creation.draft);
  unsubscribe();
  rememberAgenda(store, creation);
  assert.deepEqual(labels, ['草稿', '待核对', '草稿', '']);
});

test('the list and cross-month search recover the chosen draft, never the last unrelated editor', () => {
  const store = new AgendaDrafts();
  const draft = { ...itemDraft(original), notes: '保留甲' };
  rememberAgenda(store, { draft, day: original.date, view: 'calendar', pending: false });
  const other = { ...original, id: 'b', title: '乙' };
  assert.equal(agendaRowEdit(store, other).state, 'clean');
  assert.equal(agendaRowEdit(new AgendaDrafts(), original).state, 'clean');
  assert.deepEqual(agendaRowEdit(store, original), { draft, state: 'restored' });
  assert.notEqual(agendaRowEdit(store, original).draft, draft);
  assert.deepEqual(agendaRowEdit(store, newer), { draft, state: 'changed' });
  assert.equal(store.entries.size, 1);
});

test('a detached write is scoped to one item and needs a fresh receipt after settling', () => {
  const store = new AgendaDrafts();
  const draft = { ...itemDraft(original), notes: '正在保存' };
  const snapshot = { draft, day: original.date, view: 'calendar', pending: false };
  rememberAgenda(store, snapshot);
  const finish = store.beginWrite(original.id);
  assert.equal(store.beginWrite(original.id), undefined);
  assert.equal(agendaRowEdit(store, original).state, 'pending');
  assert.equal(store.isWriting('b'), false);
  rememberAgenda(store, { ...snapshot, pending: true });
  const reopened = agendaRowEdit(store, original);
  rememberAgenda(store, { ...snapshot, draft: reopened.draft, pending: true });
  finish();
  forgetAgenda(store, draft);
  assert.equal(store.isWriting(original.id), false);
  assert.equal(agendaRowEdit(store, newer).state, 'pending');
  assert.equal(store.status(), '待核对');
  forgetAgenda(store, reopened.draft);
  assert.equal(agendaRowEdit(store, newer).state, 'clean');
});

test('reapplying only edited fields preserves a cross-month move and the newest revision', () => {
  const draft = { ...itemDraft(original), notes: ' 手写 ' };
  const merged = mergeAgendaDraft(draft, newer);
  assert.deepEqual(agendaFields(merged), { title: newer.title, date: newer.date, time: newer.time, notes: '手写' });
  assert.equal(merged.revision, 2);
  assert.equal(merged.original, newer);
  assert.equal(draft.revision, 1);
  assert.equal(draft.notes, ' 手写 ');
  const latest = { ...newer, revision: 3, title: '又改名', notes: '另一备注' };
  assert.equal(mergeAgendaDraft(merged, latest).title, latest.title);
  assert.equal(mergeAgendaDraft(merged, latest).notes, draft.notes);
  assert.equal(itemDraft(latest).notes, latest.notes);
});

test('an undated todo cannot gain an orphan time when resolving schedule changes', () => {
  const todo = { ...original, kind: 'todo' };
  const draft = itemDraft(todo);
  const unscheduled = { ...todo, date: null, time: null, revision: 2 };
  const withoutDate = mergeAgendaDraft({ ...draft, date: '', time: '' }, { ...todo, time: '13:45', revision: 2 });
  assert.deepEqual([withoutDate.date, withoutDate.time], ['', '']);
  const rescheduled = mergeAgendaDraft({ ...draft, time: '10:30' }, unscheduled);
  assert.deepEqual([rescheduled.date, rescheduled.time], [draft.date, '10:30']);
  assert.deepEqual(agendaFields(itemDraft(unscheduled)), { date: null, time: null, title: todo.title, notes: todo.notes });
});

test('unknown, stale and different records never replace an edit', () => {
  const draft = itemDraft(newer);
  for (const other of [null, original, { ...newer, id: 'b' }, { ...newer, kind: 'todo' }, { ...newer, revision: 2.5 }]) {
    assert.equal(matchesDraft(draft, other), false);
    assert.throws(() => mergeAgendaDraft(draft, other));
  }
  assert.throws(() => mergeAgendaDraft({ ...draft, original: undefined, revision: 0 }, newer));
});

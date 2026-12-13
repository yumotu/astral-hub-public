import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePiHistory, piHistoryMatches, piPageReceipts } from '../web/src/pi-history.ts';
import { createMessageOutbox } from '../shared/message-outbox.mjs';

test('PA and Pi reject an entire misrouted history page before confirming any receipt', () => {
  const rows = [{ payload: { id: 'A', conversationId: 'here' } }];
  const turns = [{ id: 'A' }];
  for (const page of [
    { turns },
    { turns, conversation: null },
    { turns: [{ id: 'A', conversationId: 'here' }], conversation: { id: 'here' } },
  ]) {
    assert.ok(piHistoryMatches('here', page));
    assert.deepEqual(piPageReceipts(rows, 'here', page), ['A']);
  }
  for (const page of [
    null,
    {},
    { turns: [null] },
    { turns: [{ id: '' }] },
    { turns: [...turns, ...turns] },
    { turns, conversation: { id: 'there' } },
    { turns: [...turns, { id: 'B', conversationId: 'there' }], conversation: { id: 'here' } },
  ]) {
    assert.equal(piHistoryMatches('here', page), false);
    assert.deepEqual(piPageReceipts(rows, 'here', page), []);
  }
});

test('fresh history acknowledges only matching native conversation rows, never cached gaps', () => {
  const rows = ['A', 'B', 'C'].map((id) => ({
    payload: { id, conversationId: id === 'C' ? 'elsewhere' : 'here' },
  }));
  const cached = { turns: [{ id: 'B', seq: 1 }] };
  const page = {
    turns: [
      { id: 'A', seq: 2 },
      { id: 'C', seq: 3 },
    ],
  };
  assert.equal(mergePiHistory(cached, page.turns).turns.length, 3);
  assert.deepEqual(piPageReceipts(rows, 'here', page), ['A']);
  assert.deepEqual(piPageReceipts(rows, 'here', { ...page, conversation: { id: 'old' } }), []);
  assert.deepEqual(piPageReceipts(rows, 'here', { turns: [] }), []);
});

test('a late first POST failure does not restore a row confirmed by history or repeat its successor', async () => {
  const calls = [];
  const first = Promise.withResolvers();
  const box = createMessageOutbox({
    send: async ({ id }) => {
      calls.push(id);
      if (id === 'A') return first.promise;
      return { task: { id, conversationId: 'here', status: 'queued' } };
    },
    lookup: async () => null,
  });
  for (const id of ['A', 'B']) box.add({ id, conversationId: 'here' });
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['A']);
  const confirm = () =>
    box.confirm(piPageReceipts(box.snapshot(), 'here', { turns: [{ id: 'A' }] }));
  confirm();
  confirm();
  first.reject(new Error('lost response'));
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['A', 'B']);
  assert.deepEqual(
    box.snapshot().map((r) => [r.payload.id, r.status]),
    [['B', 'accepted']],
  );
  box.close();
});

const rows = (first, count = 50, step = 1) =>
  Array.from({ length: count }, (_, i) => {
    const seq = first + i * step;
    return { id: 'row-' + seq, seq, input: '问题 ' + seq, output: String(seq) };
  });

test('a disconnected cache supplies display rows, never the pagination boundary', () => {
  let history = mergePiHistory({ turns: rows(101) }, rows(202));
  assert.equal(history.before, 202);
  history = mergePiHistory(history, rows(152), 202);
  assert.equal(history.before, 152);
  history = mergePiHistory(history, rows(102), 152);
  assert.equal(history.before, 102);
  assert.deepEqual(history.turns, rows(101, 151));
  history = mergePiHistory(history, rows(76, 26), 102);
  assert.equal(history.before, null);
  assert.deepEqual(history.turns, rows(76, 176));
});

test('partly overlapping pages replace stale data without inventing sequence numbers', () => {
  const turns = rows(310, 50, 3);
  turns[25].output = '旧正文';
  let history = mergePiHistory({ turns }, rows(385, 50, 3));
  assert.equal(history.before, 385);
  assert.deepEqual(history.turns, rows(310, 75, 3));
  history = mergePiHistory(history, rows(235, 50, 3), 385);
  assert.equal(history.before, 235);
  assert.deepEqual(history.turns, rows(235, 100, 3));
  history = mergePiHistory(history, [], 235);
  assert.equal(history.before, null);
});

test('an overlapping head preserves the window but a disjoint refresh supersedes late reads', () => {
  let history = mergePiHistory({ turns: [] }, rows(301));
  history = mergePiHistory(history, rows(251), 301);
  history = mergePiHistory(history, rows(320));
  assert.equal(history.before, 251);
  const latest = mergePiHistory(history, rows(700));
  assert.equal(latest.before, 700);
  assert.equal(mergePiHistory(latest, rows(201), 251), latest);
  assert.equal(mergePiHistory(latest, rows(320)), latest);
  assert.equal(mergePiHistory(latest, rows(651), 700), latest);
});

test('an empty or short response terminates paging, a full display cache without a cursor does not', () => {
  assert.equal(mergePiHistory({ turns: [] }, []).before, null);
  assert.equal(mergePiHistory({ turns: [] }, rows(3, 49)).before, null);
  assert.equal(
    mergePiHistory(
      { turns: [] },
      rows(1).map(({ id }) => ({ id })),
    ).before,
    undefined,
  );
  const full = mergePiHistory({ turns: [] }, rows(1));
  assert.equal(full.before, 1);
  const complete = mergePiHistory(full, [], 1);
  assert.equal(mergePiHistory(complete, rows(2)).before, null);
});

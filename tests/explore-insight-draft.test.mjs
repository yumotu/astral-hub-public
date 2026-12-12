import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adoptSuggestion,
  editInsight,
  outcomeFor,
  pruneDrafts,
  recordOutcome,
  selectCards,
  startDraft,
} from '../web/src/explore/insight-draft.ts';
import { syncInsight } from '../web/src/explore/collection.ts';

const text = '两地的水位不同';
const saved = { receipt: { id: 'm', status: 'saved' } };
const unknown = { retryOf: 'previous', error: '503' };

test('handwriting including an explicit blank survives changing or clearing cards until adoption', () => {
  for (const value of [text, '', '  ']) {
    let draft = editInsight(startDraft('a'), value);
    draft = selectCards({ ...draft, memory: true, lesson: true }, new Set());
    assert.equal(draft.edited, value);
    assert.equal(draft.memory || draft.lesson, false);
    draft = selectCards(draft, new Set(['b']));
    assert.equal(draft.edited, value);
    assert.deepEqual([...draft.editedFrom], ['a']);
    draft = adoptSuggestion({ ...draft, lesson: true });
    assert.equal(draft.edited, undefined);
    assert.equal(draft.editedFrom, undefined);
    assert.equal(draft.lesson, false);
  }
});

test('independent receipts require the exact cards, trimmed text and destination', () => {
  let draft = selectCards(startDraft('a'), new Set(['a', 'b']));
  draft = recordOutcome(draft, text, 'memory', saved);
  draft = recordOutcome(draft, text, 'lesson', unknown);
  const original = draft;
  draft = selectCards(draft, new Set(['b', 'a']));
  assert.deepEqual(outcomeFor(draft, ' ' + text + ' ', 'lesson'), unknown);
  assert.deepEqual(outcomeFor(draft, text, 'memory'), saved);
  assert.equal(outcomeFor(draft, text + '。', 'memory'), undefined);
  draft = selectCards(draft, new Set(['a', 'c']));
  assert.equal(outcomeFor(draft, text, 'memory'), undefined);
  assert.equal(outcomeFor(draft, text, 'lesson'), undefined);
  draft = recordOutcome(draft, text, 'lesson', { receipt: { id: 'other', status: 'ready' } });
  draft = selectCards(draft, original.ids);
  assert.deepEqual(outcomeFor(draft, text, 'lesson'), unknown);
  draft = recordOutcome(draft, text, 'lesson', { receipt: { id: 'l', status: 'generating' } });
  assert.equal(outcomeFor(draft, text, 'lesson').receipt.status, 'generating');
  assert.deepEqual(outcomeFor(draft, text, 'memory'), saved);
  assert.equal(draft.attempts.length, 3);
  assert.deepEqual(outcomeFor(original, text, 'lesson'), unknown);
});

test('unknown retry of a failed generation reuses the same id after reopening and reordering', async () => {
  const ids = [];
  const fail = async (_, body) => {
    ids.push(body.id);
    throw new Error('offline');
  };
  let draft = selectCards(startDraft('a'), new Set(['a', 'b']));
  for (const retryOf of [undefined, unknown.retryOf]) {
    await assert.rejects(
      syncInsight(fail, 'lesson', [{ id: 'a' }, { id: 'b' }], text, retryOf),
      /offline/,
    );
  }
  draft = recordOutcome(draft, text, 'lesson', unknown);
  draft = selectCards(draft, new Set(['b', 'a']));
  const previous = outcomeFor(draft, text, 'lesson');
  await assert.rejects(
    syncInsight(fail, 'lesson', [{ id: 'b' }, { id: 'a' }], text, previous.retryOf),
    /offline/,
  );
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ids[1], ids[2]);
});

test('deletion removes dependent drafts and obsolete receipts without touching unrelated cards', () => {
  const before = selectCards(startDraft('a'), new Set(['x']));
  const drafts = new Map([
    ['x', startDraft('x')],
    ['a', before],
    ['b', selectCards(editInsight(before, text), new Set(['b']))],
    ['c', selectCards(recordOutcome(before, text, 'memory', saved), new Set(['c']))],
    ['d', editInsight(startDraft('d'), text)],
  ]);
  const pruned = pruneDrafts(drafts, new Set(['a', 'b', 'c', 'd']));
  assert.deepEqual([...pruned.keys()], ['c', 'd']);
  assert.equal(pruned.get('c').attempts.length, 0);
  assert.equal(pruned.get('d').edited, text);
  assert.equal(drafts.get('c').attempts.length, 1);
  assert.equal(pruneDrafts(drafts, new Set()).size, 0);
  assert.equal(startDraft('d').edited, undefined);
});

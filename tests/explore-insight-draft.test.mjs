import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adoptSuggestion,
  editInsight,
  hasOtherInsightWork,
  openableLessonId,
  openableMemoryId,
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

test('only verified lesson receipts for the selected cards, content and destination can open', async () => {
  const draft = { ...startDraft('a'), lesson: true };
  const cards = [{ id: 'a' }];
  for (const status of ['ready', 'generating']) {
    const receipt = await syncInsight(
      async (_, input) => ({ lesson: { ...input, status } }),
      'lesson',
      cards,
      text,
    );
    const submitted = recordOutcome(draft, text, 'lesson', { receipt });
    assert.equal(openableLessonId(submitted, ' ' + text), receipt.id);
    assert.equal(openableLessonId(submitted, text + '新'), undefined);
    assert.equal(openableLessonId({ ...submitted, lesson: false }, text), undefined);
    assert.equal(openableLessonId({ ...submitted, ids: new Set(['b']) }, text), undefined);
    assert.equal(
      openableLessonId(recordOutcome(draft, text, 'memory', { receipt }), text),
      undefined,
    );
    assert.equal(
      openableLessonId(recordOutcome(submitted, text, 'lesson', { receipt, error: '503' }), text),
      undefined,
    );
    const retried = await syncInsight(
      async (_, input) => ({ lesson: { ...input, status } }),
      'lesson',
      cards,
      text,
      receipt.id,
    );
    assert.notEqual(receipt.id, retried.id);
    assert.equal(
      openableLessonId(
        recordOutcome(submitted, text, 'lesson', { receipt: retried, retryOf: receipt.id }),
        text,
      ),
      retried.id,
    );
    await assert.rejects(
      syncInsight(
        async (_, input) => ({ lesson: { ...input, status, id: retried.id } }),
        'lesson',
        cards,
        text,
      ),
      /不一致/,
    );
  }
});

test('empty, failed and malformed receipt IDs do not create lesson links', () => {
  const draft = { ...startDraft('a'), lesson: true };
  const id = '12345678-1234-8abc-9abc-123456789abc';
  for (const outcome of [
    {},
    { error: '503' },
    { receipt: { id, status: 'error' } },
    { receipt: { id, status: 'saved' } },
    ...[
      undefined,
      null,
      123,
      [id],
      '',
      '../' + id,
      id + '\n',
      id + '?x',
      id.replace('-9abc-', '-1abc-'),
      '00000000-0000-0000-0000-000000000000',
    ].map((value) => ({ receipt: { status: 'ready', id: value } })),
  ]) {
    assert.equal(openableLessonId(recordOutcome(draft, text, 'lesson', outcome), text), undefined);
  }
});

test('other cards and outstanding attempts survive until explicit departure or discard', () => {
  const drafts = new Map([
    ['a', editInsight(startDraft('a'), text)],
    ['b', startDraft('b')],
  ]);
  assert.equal(hasOtherInsightWork(drafts, 'a'), false);
  assert.equal(hasOtherInsightWork(drafts, 'b'), true);
  drafts.set('b', { ...startDraft('b'), memory: true });
  assert.equal(hasOtherInsightWork(drafts, 'a'), true);
  drafts.delete('b');
  drafts.set('a', recordOutcome(startDraft('a'), text, 'memory', unknown));
  assert.equal(hasOtherInsightWork(drafts, 'a'), true);
  drafts.set('a', recordOutcome(drafts.get('a'), text, 'memory', saved));
  assert.equal(hasOtherInsightWork(drafts, 'a'), false);
});

test('saved memory is addressable only for the same cards, content and destination', async () => {
  const draft = {
    ...selectCards(startDraft('a'), new Set(['a', 'b'])),
    memory: true,
    lesson: true,
  };
  const receipt = await syncInsight(
    async (_, memory) => ({ memory }),
    'memory',
    [{ id: 'a' }, { id: 'b' }],
    text,
  );
  const submitted = recordOutcome(draft, text, 'memory', { receipt });
  assert.equal(openableMemoryId(submitted, ' ' + text + ' '), receipt.id);
  assert.equal(openableMemoryId({ ...submitted, ids: new Set(['b', 'a']) }, text), receipt.id);
  assert.equal(openableLessonId(submitted, text), undefined);
  assert.equal(openableMemoryId({ ...submitted, memory: false }, text), undefined);
  assert.equal(openableMemoryId({ ...submitted, ids: new Set(['a', 'c']) }, text), undefined);
  assert.equal(openableMemoryId(submitted, text + '变化'), undefined);
  assert.equal(
    openableMemoryId(recordOutcome(draft, text, 'lesson', { receipt }), text),
    undefined,
  );
  assert.equal(
    openableMemoryId(recordOutcome(submitted, text, 'memory', { receipt, error: '503' }), text),
    undefined,
  );
  const one = await syncInsight(
    async (_, memory) => ({ memory }),
    'memory',
    [{ id: 'a' }, { id: 'b' }],
    '潮',
  );
  assert.equal(
    openableMemoryId(recordOutcome(draft, '潮', 'memory', { receipt: one }), '潮'),
    one.id,
  );
});

test('memory navigation rejects missing, malformed and non-saved receipts', () => {
  const draft = { ...startDraft('a'), memory: true };
  const id = '12345678-1234-8abc-9abc-123456789abc';
  for (const outcome of [
    {},
    { error: 'not confirmed' },
    ...['error', 'generating', 'ready'].map((status) => ({ receipt: { status, id } })),
    ...[
      '',
      null,
      undefined,
      [id],
      42,
      id + '?next',
      id + '/path',
      '../' + id,
      '00000000-0000-0000-0000-000000000000',
    ].map((value) => ({ receipt: { id: value, status: 'saved' } })),
  ])
    assert.equal(openableMemoryId(recordOutcome(draft, text, 'memory', outcome), text), undefined);
  assert.equal(
    hasOtherInsightWork(new Map([['b', selectCards(startDraft('b'), new Set(['a']))]]), 'a'),
    true,
  );
});

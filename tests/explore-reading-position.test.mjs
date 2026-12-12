import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createReadingHistory,
  READING_KEY,
  readingScope,
} from '../web/src/explore/reading-position.ts';

function storage(value = null) {
  return {
    getItem(key) {
      assert.equal(key, READING_KEY);
      return value;
    },
    setItem(key, raw) {
      assert.equal(key, READING_KEY);
      value = raw;
    },
  };
}
const scope = await readingScope('server-a:account-a');
const card = randomUUID();
const point = { offset: 7243, inset: 12 };

test('history separates server, account and card, retains last choice and stores no content', async () => {
  const store = storage();
  const history = createReadingHistory(() => store);
  const other = await readingScope('server-a:account-b');
  const peer = await readingScope('server-b:account-a');
  const second = randomUUID();
  history.visit(scope, card, { ...point, quote: 'secret text' });
  history.visit(scope, second, null);
  history.visit(other, card, { offset: 45, inset: 1 });
  assert.equal(history.latest(scope), second);
  assert.equal(history.latest(other), card);
  assert.equal(history.latest(peer), undefined);
  assert.deepEqual(history.position(scope, card), point);
  assert.deepEqual(history.position(other, card), { offset: 45, inset: 1 });
  assert.equal(history.position(peer, card), null);
  assert.equal(history.position(scope, second), null);
  const raw = store.getItem(READING_KEY);
  assert.doesNotMatch(raw, /secret|account|server/);
  assert.deepEqual(Object.keys(JSON.parse(raw)[0]).sort(), ['card', 'point', 'scope']);
  const restored = createReadingHistory(() => store);
  assert.deepEqual(restored.position(scope, card), point);
  restored.visit(scope, card, null);
  assert.equal(restored.position(scope, card), null);
  assert.equal(restored.latest(scope), card);
});

test('visits are deduplicated and bounded across scopes and cards', async () => {
  const store = storage();
  const history = createReadingHistory(() => store);
  for (let i = 0; i < 80; i++) {
    history.visit(await readingScope('account-' + i), randomUUID(), point);
    history.visit(scope, card, { offset: i, inset: 0 });
  }
  const raw = store.getItem(READING_KEY);
  assert.ok(raw.length <= 8192);
  assert.equal(JSON.parse(raw).length, 32);
  assert.equal(JSON.parse(raw).filter((row) => row.card === card).length, 1);
  assert.equal(history.position(scope, card).offset, 79);
  assert.equal(history.latest(await readingScope('account-0')), undefined);
});

test('corrupt, oversized and unexpected storage cannot move a card or retain extra fields', () => {
  for (const raw of [
    '{',
    'null',
    '{}',
    ' '.repeat(8193),
    JSON.stringify(Array(33).fill({ card, scope, point })),
    ...[
      {},
      { offset: -1, inset: 2 },
      { offset: 48000, inset: 1 },
      { offset: 5.2, inset: 4 },
      { offset: 1, inset: 900 },
      { offset: '0', inset: 5 },
    ].map((value) => JSON.stringify([{ card, scope, point: value }])),
  ]) {
    const store = storage(raw);
    const history = createReadingHistory(() => store);
    assert.equal(history.latest(scope), undefined);
    history.visit(scope, card, point);
    assert.deepEqual(history.position(scope, card), point);
  }
  const store = storage(
    JSON.stringify([{ card, scope, point: { ...point, title: 'secret' }, user: 'secret' }]),
  );
  const history = createReadingHistory(() => store);
  history.visit(scope, randomUUID(), null);
  history.visit(scope, 'secret', point);
  history.visit('secret', card, point);
  assert.doesNotMatch(store.getItem(READING_KEY), /secret/);
});

test('denied session storage and quota exhaustion degrade to in-memory bookmarks', () => {
  const denied = () => {
    throw new Error('blocked');
  };
  for (const access of [denied, () => ({ getItem: () => null, setItem: denied })]) {
    const history = createReadingHistory(access);
    history.visit(scope, card, point);
    history.visit(scope, randomUUID(), null);
    assert.deepEqual(history.position(scope, card), point);
    assert.equal(createReadingHistory(access).position(scope, card), null);
  }
});

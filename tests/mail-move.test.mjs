import test from 'node:test';
import assert from 'node:assert/strict';
import { moveOptions, matchesMovePreview } from '../web/src/mail-move.ts';

test('mail destinations show distinct parent paths and omit the current mailbox', () => {
  const boxes = ['INBOX', '甲/资料', '乙/资料'].map((path) => ({
    path,
    name: path.split('/').pop(),
  }));
  const list = moveOptions(boxes, 'INBOX');
  assert.deepEqual(
    list.map((item) => item.label),
    ['资料 · 甲/资料', '资料 · 乙/资料'],
  );
  assert.deepEqual(moveOptions([...boxes].reverse(), 'INBOX'), [...list].reverse());
  assert.deepEqual(moveOptions(boxes.slice(0, 1), 'INBOX'), []);
});
test('a movement confirmation must match this folder, complete UID set and destination', () => {
  const selection = { mailbox: 'INBOX', destination: '乙/资料', uids: [2, 1] };
  const good = {
    action: 'move',
    id: 'receipt',
    state: 'prepared',
    mailbox: 'INBOX',
    destination: '乙/资料',
    messages: [{ uid: 1 }, { uid: 2 }],
  };
  assert.ok(matchesMovePreview(selection, good));
  for (const change of [
    { id: '' },
    { state: 'done' },
    { action: 'trash' },
    { mailbox: 'other' },
    { destination: '甲/资料' },
    { messages: [{ uid: 1 }, { uid: 1 }] },
    { messages: [{ uid: 3 }, { uid: 2 }] },
    { messages: [{ uid: 1 }] },
    { messages: null },
  ]) {
    assert.equal(matchesMovePreview(selection, { ...good, ...change }), false);
  }
});

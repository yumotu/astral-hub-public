import assert from 'node:assert/strict';
import test from 'node:test';
import { readFrontier, repliesSince, rememberReading } from '../web/src/pa-reading-ledger.ts';

const row = (id, status, output = '一段内容') => ({
  turn: { id, output },
  task: status ? { id, status } : null,
});

test('only finished replies following a reading mark count, never older pages, errors or partial text', () => {
  const posted = row('old');
  const frontier = readFrontier([posted, row('stream', 'running')]);
  assert.equal(
    repliesSince(frontier, [row('earlier'), posted, row('stream', 'running', '正文片段')]),
    0,
  );
  assert.equal(
    repliesSince(frontier, [posted, row('stream', 'error'), row('x', 'interrupted')]),
    0,
  );
  assert.equal(
    repliesSince(frontier, [
      row('earlier'),
      posted,
      row('stream'),
      row('next', 'done'),
      row('partial', 'running'),
    ]),
    2,
  );
  assert.equal(
    repliesSince(frontier, [posted, row('stream', 'done'), row('empty', 'done', '')]),
    1,
  );
  assert.equal(
    repliesSince(frontier, [
      posted,
      row('stream'),
      { turn: { id: 'file', output: '', artifacts: [{}] } },
    ]),
    2,
  );
  assert.equal(repliesSince(frontier, [row('unrelated')]), 0);
});

test('reading position follows the reader without counting old messages twice or copying answers', () => {
  const marks = new Map();
  const history = [row('start'), row('boundary')];
  rememberReading(marks, 'a', { id: 'start', offset: -19 }, history);
  const more = [...history, row('arrived')];
  rememberReading(marks, 'a', { id: 'boundary', offset: -85 }, more);
  assert.deepEqual(marks.get('a').position, { id: 'boundary', offset: -85 });
  assert.equal(repliesSince(marks.get('a').frontier, more), 1);
  assert.doesNotMatch(JSON.stringify([...marks]), /一段内容/);
  for (let i = 0; i < 24; i++) rememberReading(marks, String(i), { id: 'start', offset: 0 }, more);
  assert.equal(marks.size, 24);
  assert.ok(!marks.has('a'));
  const separate = new Map();
  assert.equal(separate.size, 0);
});

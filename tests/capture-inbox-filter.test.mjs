import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { captureRequest } from '../shared/capture-inbox.mjs';
import { filterCaptures, indexCaptures } from '../web/src/capture-inbox-filter.ts';

const entry = (text) => ({
  id: randomUUID(), text, source: 'share', savedAt: '2026-12-12T00:00:00Z', truncated: false,
});
const draft = entry('  会议摘要\r\nhttps://example.invalid/ＡＢＣ?q=1  ');
const duplicate = entry(draft.text);
const pending = {
  ...entry('下一轮会议'), operation: { kind: 'agenda', title: '联系小组', date: '2099-10-10', time: '12:00' },
};
const complete = {
  ...entry('项目一'), operation: { kind: 'project', projectId: 'hidden-project', title: '星屿 Release' },
  receipt: 'hidden-receipt',
};
const items = [draft, pending, complete, duplicate];
const select = (query = '', filter = 'all', kept = []) =>
  filterCaptures(indexCaptures(items), query, filter, new Set(kept));
const visible = (result) => result.rows.map(({ item }) => item);

test('state is based on receipt and operation, with separate records for identical deliveries', () => {
  assert.deepEqual(visible(select()), items);
  assert.deepEqual(visible(select('', 'unprocessed')), [draft, duplicate]);
  assert.deepEqual(visible(select('', 'pending')), [pending]);
  assert.deepEqual(visible(select('', 'complete')), [complete]);
  assert.equal(select('missing', 'complete').pending, 1);
});

test('literal terms can span title and body, ignoring width, case and extra whitespace', () => {
  assert.deepEqual(visible(select(' \tABC?q=1   会议\n')), [draft, duplicate]);
  assert.deepEqual(visible(select('下一轮 小组', 'pending')), [pending]);
  assert.deepEqual(visible(select('项目 RELEASE', 'complete')), [complete]);
  assert.deepEqual(visible(select('RELEASE', 'pending')), []);
  for (const hidden of [draft.id, complete.receipt, complete.operation.projectId, '.*']) {
    assert.deepEqual(visible(select(hidden)), []);
  }
  assert.equal(select('\n 　').active, false);
});

test('editing, removal and outcome exceptions never inflate the match count or reorder rows', () => {
  const result = select('小组', 'pending', [duplicate.id, pending.id, draft.id]);
  assert.equal(result.matches, 1);
  assert.deepEqual(visible(result), [draft, pending, duplicate]);
  assert.deepEqual(result.rows.map((row) => row.retained), [true, false, true]);
  assert.deepEqual(visible(select('小组', 'pending')), [pending]);
  assert.deepEqual(visible(select('missing', 'all', [complete.id])), [complete]);
});

test('filtering preserves original data, retry identity and account isolation', () => {
  const before = structuredClone(items);
  const request = captureRequest(pending);
  const [retry] = visible(select('missing', 'complete', [pending.id]));
  assert.equal(retry, pending);
  assert.deepEqual(captureRequest(retry), request);
  assert.deepEqual(items, before);
  assert.deepEqual(filterCaptures(indexCaptures([]), '会议', 'all', new Set([draft.id])).rows, []);
  const long = entry('混'.repeat(7800) + 'https://example.invalid/Mixed');
  const result = filterCaptures(indexCaptures([long]), '混 mixed', 'all', new Set());
  assert.deepEqual(visible(result), [long]);
});

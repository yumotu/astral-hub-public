import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationState } from '../web/src/pa-agentcore.ts';
import { transcriptParts, findTranscript } from '../web/src/pa-transcript.ts';

const question = (id, text) => ({ id, text, role: 'user', createdAt: '2026-12-12T02:00:00Z' });
test('PA find includes exactly visible conversation, voice and queued text, never debug fields', () => {
  const turn = {
    id: 'a',
    input: '今天去哪里',
    output: '今天去绿道',
    thinking: '秘密',
    timeline: [{ kind: 'text', text: '秘密' }],
  };
  const feed = [
    { id: 'a', input: '秘密', conversationId: 'server', status: 'running' },
    { id: 'b', input: '今天去沿河', status: 'queued', conversationId: 'server' },
    { id: 'c', input: '秘密', status: 'queued', conversationId: 'elsewhere' },
  ];
  const rows = [
    {
      payload: { id: 'd', conversationId: 'server', input: '今天还要做什么' },
      status: 'unknown',
      error: '秘密',
    },
  ];
  const model = conversationState('server', [turn], feed, rows);
  const parts = transcriptParts(model, [question('f', '委派记录')]);
  assert.equal(findTranscript(parts, '秘密').total, 0);
  assert.equal(findTranscript(parts, '委派记录').total, 0);
  assert.deepEqual(
    findTranscript(parts, '今天').hits.map((i) => [i.id, i.role]),
    [
      ['d', 'user'],
      ['b', 'user'],
      ['a', 'assistant'],
      ['a', 'user'],
    ],
  );
  assert.equal(findTranscript(transcriptParts(null, [question('f', '委派记录')]), '委派').total, 1);
});

test('PA find maps composed, expanded and full-width text back to the exact original range', () => {
  for (const [source, query, match] of [
    ['…　　 纸船　ＡＰＩ', 'api', 'ＡＰＩ'],
    ['山谷e\u0301的回声', 'É', 'e\u0301'],
    ['ﬃ清晨\n海边', '清晨', '清晨'],
    ['湖边ﬃ去处', 'ffi', 'ﬃ'],
    ['试剂(1+2)和表格', ' (1+2) ', '(1+2)'],
    ['a𠮷到访'.repeat(80) + '星屿', '星屿', '星屿'],
  ]) {
    const { hits, total } = findTranscript([question('a', source)], query);
    assert.equal(total, 1);
    const hit = hits[0];
    assert.equal(hit.match, match);
    assert.equal(source.slice(hit.start, hit.end), match);
    assert.ok(hit.before.isWellFormed() && hit.after.isWellFormed());
  }
});

test('search previews preserve literal markup and bound results without losing the total', () => {
  const records = Array.from({ length: 75 }, (_, i) =>
    question(String(i), '<li>' + i + ' <span>星屿</span> 星屿'),
  );
  const { hits, total } = findTranscript(records, '星屿');
  assert.equal(total, 75);
  assert.equal(hits.length, 30);
  assert.equal(hits[0].id, '74');
  assert.equal(hits[0].before, '<li>74 <span>');
  assert.equal(findTranscript(records, '星屿', 60).hits.length, 60);
  assert.deepEqual(findTranscript(records, '  '), { hits: [], total: 0 });
});

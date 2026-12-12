import assert from 'node:assert/strict';
import test from 'node:test';
import { findPiMessages } from '../web/src/pi-message-find.ts';
import { conversationEntries } from '../shared/pi-conversation.mjs';

const turn = (id, input = '', output = '', extra = {}) => ({ id, input, output, ...extra });
const user = (id) => ({ id, role: 'user', block: 0 });
const reply = (id, block = 0) => ({ id, role: 'assistant', block });
const search = (turns, query) =>
  findPiMessages(
    turns.map((turn) => ({ turn })),
    query,
  );

test('empty, blank and literal non-matches never choose a message', () => {
  assert.deepEqual(search([], 'a'), []);
  assert.deepEqual(search([turn(1, 'something')], ' \t　 '), []);
  assert.deepEqual(search([turn(1, 'something')], '.*'), []);
  assert.deepEqual(search([turn(2, '<a> [x].*')], '[x].*'), [user(2)]);
});

test('preserves chronology and separates identical questions and answers by ID and role', () => {
  const turns = [turn('a', '相同', '相同 相同'), turn('b', '相同'), turn('c', '', '相同')];
  assert.deepEqual(search(turns, ' 相同 '), [user('a'), reply('a'), user('b'), reply('c')]);
  assert.deepEqual(search(turns, '相同 相同 相同'), []);
});

test('matches full-width Latin, mixed case and long Chinese text outside the rendered tail', () => {
  const turns = Array.from({ length: 50 }, (_, i) => turn(i, '', '短句'));
  turns[0] = turn(0, 'ＡbC１２', '数据'.repeat(6000) + '末尾的ABC12');
  assert.deepEqual(search(turns, 'abc12'), [user(0), reply(0)]);
  assert.deepEqual(search(turns, '末尾的Ａｂｃ12'), [reply(0)]);
});

test('only public question and visible timeline text are eligible, one hit per reply', () => {
  const record = turn('one', '正文', '隐藏汇总', {
    system: '隐藏系统',
    thinking: '隐藏思考',
    tools: [{ output: '隐藏工具' }],
    supplements: [{ input: '隐藏补充' }],
    attachments: [{ name: '隐藏附件' }],
    artifacts: [{ name: '隐藏文件' }],
    execution: { summary: '隐藏执行详情' },
    timeline: [
      { kind: 'thinking', text: '隐藏推理' },
      { kind: 'text', text: '介绍' },
      { kind: 'tool', arguments: '隐藏参数', output: '隐藏输出' },
      { kind: 'text', text: '正文' },
      { kind: 'text', text: '正文' },
    ],
  });
  assert.deepEqual(search([record], '隐藏'), []);
  assert.deepEqual(search([record], '正文'), [user('one'), reply('one', 1)]);
  assert.deepEqual(search([record], '介绍正文'), []);
  assert.deepEqual(
    search([{ ...record, timeline: [{ kind: 'thinking', text: '隐藏' }] }], '隐藏'),
    [],
  );
});

test('uses the same writing body as copy and omits private control attributes', () => {
  const item = turn(1, '', ':::writing{variant="email" title="标题" id="元数据"}\n邮件内容\n:::');
  assert.deepEqual(search([item], '邮件内容'), [reply(1)]);
  assert.deepEqual(search([item], '元数据'), []);
});

test('current live task deduplicates with history, ignoring other scopes, orphan supplements and queued messages', () => {
  const task = {
    id: 'stream',
    conversationId: 'here',
    status: 'running',
    input: '问题',
    output: '正文',
  };
  const tasks = [
    task,
    { ...task, id: 'else', conversationId: 'other' },
    { ...task, id: 'orphan', parentId: 'old', status: 'error' },
    { ...task, id: 'later', status: 'queued' },
  ];
  const entries = conversationEntries([], tasks, 'here');
  assert.deepEqual(findPiMessages(entries, '正文'), [reply('stream')]);
  assert.deepEqual(findPiMessages(entries, '问题'), [user('stream')]);
  const saved = conversationEntries([turn('stream', '问题', '最终正文')], tasks, 'here');
  assert.deepEqual(findPiMessages(saved, '正文'), [reply('stream')]);
  assert.deepEqual(findPiMessages(saved, '最终'), [reply('stream')]);
});

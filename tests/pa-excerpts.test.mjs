import test from 'node:test';
import assert from 'node:assert/strict';
import { composeExcerpts, turnExcerpts } from '../web/src/pa-excerpts.ts';

const turns = [
  {
    id: 'internal-a',
    input: '在哪里集合？',
    output: '未选上下文。确认在木桥集合。请勿包含此句。',
    createdAt: '2030-04-06T02:30:00Z',
    attachments: [{ id: 'file', name: '私人资料.txt' }],
    thinking: '内部思考',
  },
  { id: 'not-chosen', input: '天气如何？', output: '稍后再看。' },
  {
    id: 'internal-b',
    input: '在哪里集合？',
    output: '建议改在北岸。另一段回答。',
    createdAt: '2030-04-06T02:30:00Z',
  },
];
const [q1, intro, a1] = turnExcerpts(turns[0]);
const [q2, a2] = turnExcerpts(turns[2]);
const select = (...items) => new Map(items.map((e) => [e.key, e]));
const picks = select(a2, q2, a1, q1, a2);

test('跨纪要和备忘勾选同名问答，按原对话顺序输出，仅含勾选的提问和原句', () => {
  const result = composeExcerpts(turns, picks);
  assert.equal(result.stale.size, 0);
  assert.equal(result.count, 2);
  assert.equal(picks.size, 4);
  assert.equal(result.text.match(/在哪里集合？/g).length, 2);
  assert.match(result.text, /确认在木桥集合。[\s\S]+建议改在北岸。/u);
  assert.doesNotMatch(
    result.text,
    /internal|未选上下文|请勿包含|天气如何|私人资料|内部思考|另一段回答/,
  );
  assert.equal(composeExcerpts(turns, new Map([...picks].reverse())).text, result.text);
  const onlyAnswer = composeExcerpts(turns, select(a1, a2)).text;
  assert.doesNotMatch(onlyAnswer, /在哪里集合/);
  assert.match(onlyAnswer, /第 1 轮[\s\S]+第 3 轮/);
});

test('来源更新、失效或编号冲突时阻止整份导出，不静默省略，不采用新回答', () => {
  const one = turns[0];
  for (const rows of [
    turns.slice(1),
    [one, ...turns],
    [{ ...one, output: '已变化' }, ...turns.slice(1)],
    [{ ...one, input: '更新' }, ...turns.slice(1)],
    [{ ...one, createdAt: '2030-04-07T02:30:00Z' }, ...turns.slice(1)],
  ]) {
    const preview = composeExcerpts(rows, picks);
    assert.equal(preview.text, '');
    assert.deepEqual(preview.stale, new Set([a1.key, q1.key]));
    const keep = new Map([...picks].filter(([id]) => !preview.stale.has(id)));
    assert.match(composeExcerpts(rows, keep).text, /建议改在北岸。/);
  }
  assert.equal(composeExcerpts([], new Map()).text, '');
  assert.equal(composeExcerpts(turns, new Map()).text, '');
});

test('不截断长文、多行和组合字符，未完成的回复仅摘提问，不加入虚构回答', () => {
  const input = '𠮷'.repeat(900) + '\n保留   间距、Café？';
  const long = '结论为 ' + '一段很长的文字'.repeat(125) + ' v1.2.3。';
  const source = [
    { id: 'x', input, output: '' },
    { id: 'y', input: '', output: long },
  ];
  const entries = source.flatMap(turnExcerpts);
  assert.equal(entries.length, 2);
  const { text } = composeExcerpts(source, select(...entries));
  assert.ok(text.includes(input));
  assert.ok(text.includes(long));
  assert.doesNotMatch(text, /undefined|null|暂无回答|附件消息/);
});

test('同一段重复句子按位置区分，保留版本、网址和中文引号，勾选不带出相邻句', () => {
  const row = {
    id: 'x',
    input: '',
    output:
      '“保留这个。”下一句！\n记录 v1.2.3 和 https://example.org/a?x=0.1 好吗？\n  重复。重复。',
  };
  const list = turnExcerpts(row);
  assert.deepEqual(
    list.map((i) => i.text),
    [
      '“保留这个。”',
      '下一句！',
      '记录 v1.2.3 和 https://example.org/a?x=0.1 好吗？',
      '重复。',
      '重复。',
    ],
  );
  assert.equal(select(...list).size, 5);
  assert.equal(
    (composeExcerpts([row], select(list[3], list[4])).text.match(/重复。/g) || []).length,
    2,
  );
  assert.doesNotMatch(composeExcerpts([row], select(list[0])).text, /下一句|记录|重复/);
  assert.deepEqual(turnExcerpts({ id: 'z', input: '   ', output: '' }), []);
  assert.equal(composeExcerpts(turns, select({ ...intro, text: '替换' })).text, '');
});

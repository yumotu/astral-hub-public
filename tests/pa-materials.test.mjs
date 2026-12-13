import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  markPin,
  materialIndex,
  readPins,
  filterMinutes,
  filterMaterialFiles,
  fileTextHit,
  searchMaterialText,
  findPinnedPages,
  removeUnavailablePins,
} from '../web/src/pa-materials.ts';
import { sendSettings, saveSendSettings } from '../web/src/pa-send-settings.ts';
function inventory() {
  const entries = new Map();
  return { getItem: (k) => entries.get(k) ?? null, setItem: (k, v) => entries.set(k, v) };
}
test('资料查找限定同一份文件的名称和关联提问，保留原始来源与同名编号', () => {
  const a = { id: 'first', name: '观测记录.pdf', text: '不读正文' };
  const b = { id: 'second', name: '观测记录.ＰＤＦ' };
  const { files } = materialIndex([
    { id: 'old', input: '清晨 Ｃａｆｅ́ 集合', attachments: [a] },
    {
      id: 'new',
      input: '河边'.repeat(60) + '水鸟',
      output: '不搜索答复',
      artifacts: [b],
      supplements: [{ input: '夜间补充', attachments: [{ id: 'note', name: '备注.txt' }] }],
    },
  ]);
  const find = (q, src = 'all') => filterMaterialFiles(files, q, src);
  assert.deepEqual(find('  '), files);
  assert.deepEqual(find('观测　PDF'), [files[0], files[2]]);
  assert.deepEqual(find('pdf 水鸟', 'reply'), [files[0]]);
  assert.deepEqual(find('夜间 备', 'supplement'), [files[1]]);
  const [item] = find('café .pdf', 'upload');
  assert.equal(item, files[2]);
  assert.equal(item.duplicate, 2);
  assert.equal(item.turn, 'old');
  assert.equal(fileTextHit(item, 'pdf café', 'topic').match, 'Ｃａｆｅ́');
  assert.equal(fileTextHit(files[0], 'PDF 水鸟', 'name').match, 'ＰＤＦ');
  assert.equal(fileTextHit(files[0], 'PDF 水鸟', 'topic').match, '水鸟');
  assert.equal(fileTextHit(files[0], 'PDF', 'topic'), undefined);
  for (const q of ['水鸟 清晨', '备注 河边', '不读正文', '不搜索答复', 'first', 'server'])
    assert.deepEqual(find(q), []);
  assert.deepEqual(find('水鸟', 'upload'), []);
  assert.deepEqual(find('', 'obsolete'), []);
});

test('文件筛选没有命中时不能回退其他来源，加载更早资料后只增加匹配项', () => {
  const page = { id: 'live', artifacts: [{ id: 'r', name: '报告.txt' }] };
  const first = materialIndex([page]).files;
  const second = materialIndex([
    { id: 'prior', attachments: [{ id: 'u', name: '报告.txt' }] },
    page,
  ]).files;
  assert.deepEqual(filterMaterialFiles(first, '报告', 'upload'), []);
  assert.deepEqual(filterMaterialFiles(second, '报告', 'upload'), [second[1]]);
  assert.equal(filterMaterialFiles(second, '', 'reply')[0].duplicate, 1);
  assert.deepEqual(filterMaterialFiles([], '', 'reply'), []);
});
test('Files are deduplicated per transport, and minutes keep their exact source', () => {
  const file = { id: '1', name: '文献.pdf' };
  const turns = [
    { id: 'x', input: '原始问题', output: '前文。结论是保持原样。后记。', attachments: [file] },
    {
      id: 'y',
      input: '',
      output: '附件回复',
      supplements: [{ attachments: [file] }],
      artifacts: [{ ...file, source: 'dsh' }],
    },
    { id: 'z', input: '第二个问题', output: '', tool: '这个内容不能变成纪要' },
  ];
  const got = materialIndex(turns);
  assert.equal(got.files.length, 2);
  assert.deepEqual(
    got.minutes.map((t) => [t.id, t.question, t.excerpt]),
    [
      ['z', '第二个问题', ''],
      ['y', '附件消息', '附件回复'],
      ['x', '原始问题', '结论是保持原样。'],
    ],
  );
  assert.deepEqual(materialIndex([]), { files: [], minutes: [] });
});
test('File sources use the last reference, with distinct keys for names, transports and supplemental attachments', () => {
  const file = { id: 'a', name: '路线.md', bytes: 8 };
  const other = { ...file, id: 'b' };
  const turns = [
    { id: 'first', input: '旧问题', attachments: [file] },
    { id: 'next', input: '  新\n问题   摘要 ', attachments: [other], thinking: '内部' },
    {
      id: 'extra',
      supplements: [{ input: '补充路线', attachments: [{ ...file, source: 'dsh' }] }],
    },
    { id: 'last', input: '整理一版', artifacts: [file] },
  ];
  const { files } = materialIndex(turns);
  assert.deepEqual(
    files.map(({ id, turn, kind, topic }) => [id, turn, kind, topic]),
    [
      ['server:a', 'last', 'reply', '整理一版'],
      ['dsh:a', 'extra', 'supplement', '补充路线'],
      ['server:b', 'next', 'upload', '新 问题 摘要'],
    ],
  );
  assert.equal(files[0].file, file);
  assert.deepEqual(
    files.map((f) => f.duplicate),
    [1, 2, 3],
  );
  const older = { id: 'past', attachments: [{ ...file, id: 'c', name: '路线.ＭＤ' }] };
  const more = materialIndex([older, ...turns]).files;
  assert.deepEqual(more.slice(0, 3), files);
  assert.equal(more[3].duplicate, 4);
  assert.equal(more[3].topic, '');
  assert.equal(materialIndex([older]).files[0].duplicate, undefined);
  const pair = materialIndex([{ id: 'pair', attachments: [other, file] }]).files;
  assert.deepEqual(
    pair.map((f) => [f.file.id, f.position, f.duplicate]),
    [
      ['b', 1, 1],
      ['a', 2, 2],
    ],
  );
});
test('Minutes preserve decimals, version strings and complete links in a quoted decision', () => {
  const quote = '建议用 v1.2.3 核对 3.14，参见 https://example.org/doc?q=a.b。';
  const { minutes } = materialIndex([{ id: 't', output: 'Introduction. ' + quote + '后续。' }]);
  assert.equal(minutes[0].excerpt, quote);
});
test('Bookmarks remain room local, tolerate corrupted records and never evict an older pin silently', () => {
  const db = inventory();
  db.setItem('A', 'bad');
  assert.deepEqual(readPins(db, 'A'), []);
  assert.throws(() => markPin(db, 'A', 'new', true));
  assert.equal(db.getItem('A'), 'bad');
  db.setItem('A', '[]');
  for (let i = 0; i < 100; i++) markPin(db, 'A', String(i), true);
  assert.throws(() => markPin(db, 'A', 'new', true), /100/);
  assert.equal(readPins(db, 'A').length, 100);
  assert.deepEqual(readPins(db, 'B'), []);
  markPin(db, 'A', '99', false);
  assert.equal(markPin(db, 'A', 'new', true)[0], 'new');
  assert.deepEqual(
    readPins(
      {
        getItem() {
          throw Error();
        },
      },
      'A',
    ),
    [],
  );
});
test('Collapsed settings store only scoped mode and thinking choices, never the message text', (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const db = inventory();
  Object.defineProperty(globalThis, 'localStorage', { value: db, configurable: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  });
  const chosen = { mode: 'planning', thinking: 'high' };
  assert.ok(saveSendSettings('A', chosen));
  assert.deepEqual(sendSettings('A'), chosen);
  assert.deepEqual(sendSettings('B'), { mode: 'conversation', thinking: 'off' });
  db.setItem('astral.pa.send.v1:A', '{"mode":"unexpected","thinking":"bad"}');
  assert.deepEqual(sendSettings('A'), sendSettings('B'));
});
test('Minute search matches only the displayed question and quote, across spacing and Unicode forms', () => {
  const { minutes } = materialIndex([
    { id: 'x', input: 'ＰＡ 资料', output: '备注。建议 3.14 发布。省略段落。' },
    { id: 'y', input: '别的记录', output: '相同的 3.14。' },
  ]);
  assert.deepEqual(
    filterMinutes(minutes, ' ３．１４  pa ').map((r) => r.id),
    ['x'],
  );
  assert.deepEqual(filterMinutes(minutes, '省略段落'), []);
  assert.equal(filterMinutes(minutes, ' '), minutes);
});

test('The drawer can locate an omitted sentence in a long reply without changing its minute', () => {
  const turns = [
    {
      id: 'a',
      input: '   ＰＡ 行程',
      output: '确认北门集合。' + '沿着河岸走。'.repeat(230) + '到㍿前面的Ｃａｆｅ́。',
    },
    { id: 'b', input: '同一行程', output: '确认南门集合。' },
  ];
  const { minutes } = materialIndex(turns);
  const [row] = searchMaterialText(minutes, turns, ' pa   café ');
  assert.equal(row.minute.id, 'a');
  assert.equal(row.minute.excerpt, '确认北门集合。');
  assert.equal(row.hit.role, 'assistant');
  assert.equal(row.hit.match, 'Ｃａｆｅ́');
  assert.equal(turns[0].output.slice(row.hit.start, row.hit.end), row.hit.match);
  assert.ok(row.hit.before.startsWith('…'));
  assert.equal(searchMaterialText(minutes, turns, '南门 pa').length, 0);
  assert.deepEqual(
    searchMaterialText(minutes, turns, '行程').map((r) => r.minute.id),
    ['b', 'a'],
  );
  const question = searchMaterialText(minutes, turns, 'pa')[0].hit;
  assert.equal(question.role, 'user');
  assert.equal(question.start, 3);
  assert.equal(question.match, 'ＰＡ');
  assert.deepEqual(
    searchMaterialText(minutes, turns, ' ').map((r) => r.minute),
    minutes,
  );
});

test('Full text lookup stays in the selected rows and visible messages, without a 30-hit cutoff', () => {
  const turns = Array.from({ length: 55 }, (_, i) => ({
    id: String(i),
    input: '哪天出发',
    output: '河岸。周日出发。',
    thinking: '推演过程',
    tools: [{ output: '工具描述' }],
    attachments: [{ id: 'doc', name: '内部文件名' }],
    supplements: [{ input: '追加记录' }],
  }));
  const { minutes } = materialIndex(turns);
  assert.equal(searchMaterialText(minutes, turns, '出发').length, 55);
  const marked = [minutes[52], minutes[1]];
  assert.deepEqual(
    searchMaterialText(marked, turns, '周日').map((r) => r.hit.id),
    ['2', '53'],
  );
  for (const query of ['内部文件名', '推演过程', '工具描述', '追加记录'])
    assert.equal(searchMaterialText(minutes, turns, query).length, 0);
  assert.deepEqual(
    searchMaterialText(marked, turns.slice(5), '周日').map((r) => r.hit.id),
    ['53'],
  );
});
test('A single lookup walks at most five pages, resumes on the next explicit request, and never guesses a cursor', async () => {
  let at = { before: 73, turns: [] };
  const calls = [];
  const read = async ({ before }) => {
    calls.push(before);
    return (at = { before: before - 9, turns: [{ id: String(before) }] });
  };
  const ids = ['64', '28'];
  const ctrl = new AbortController();
  const progress = [];
  assert.equal(await findPinnedPages(at, ids, ctrl.signal, read, (n) => progress.push(n)), 'limit');
  assert.deepEqual(progress, [1, 2, 3, 4, 5]);
  assert.deepEqual(calls, [73, 64, 55, 46, 37]);
  assert.equal(
    await findPinnedPages(at, ['28'], ctrl.signal, read, (n) => progress.push(n)),
    'found',
  );
  assert.equal(progress.at(-1), 1);
  assert.equal(calls.length, 6);
  assert.equal(await findPinnedPages(at, ['missing'], ctrl.signal, async (p) => p), 'failed');
  assert.equal(
    await findPinnedPages(at, ['missing'], ctrl.signal, async () => undefined),
    'failed',
  );
  assert.equal(
    await findPinnedPages(at, ['missing'], ctrl.signal, async () => ({ turns: [], before: null })),
    'end',
  );
  assert.equal(
    await findPinnedPages(at, ['missing'], ctrl.signal, async () => {
      ctrl.abort();
      return at;
    }),
    'stopped',
  );
  assert.equal(await findPinnedPages(at, ['missing'], ctrl.signal, read), 'stopped');
  assert.equal(calls.length, 6);
});
test('Removing an unavailable bookmark leaves another tab’s newer bookmark and other rooms alone', () => {
  const db = inventory();
  markPin(db, 'a', 'gone', true);
  const selected = readPins(db, 'a');
  markPin(db, 'a', 'new', true);
  markPin(db, 'b', 'gone', true);
  assert.deepEqual(removeUnavailablePins(db, 'a', selected), ['new']);
  assert.deepEqual(readPins(db, 'b'), ['gone']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  markPin,
  materialIndex,
  readPins,
  filterMinutes,
  findPinnedPages,
  removeUnavailablePins,
} from '../web/src/pa-materials.ts';
import { sendSettings, saveSendSettings } from '../web/src/pa-send-settings.ts';
function inventory() {
  const entries = new Map();
  return { getItem: (k) => entries.get(k) ?? null, setItem: (k, v) => entries.set(k, v) };
}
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
  assert.equal(await findPinnedPages(at, ids, ctrl.signal, read, n => progress.push(n)), 'limit');
  assert.deepEqual(progress, [1,2,3,4,5]);
  assert.deepEqual(calls, [73, 64, 55, 46, 37]);
  assert.equal(await findPinnedPages(at, ['28'], ctrl.signal, read, n => progress.push(n)), 'found');
  assert.equal(progress.at(-1),1);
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markPin, materialIndex, readPins } from '../web/src/pa-materials.ts';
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

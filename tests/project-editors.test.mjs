import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectEditors } from '../web/src/project-editors.ts';

test('project drafts survive view changes and stale completions only touch the expected revision', () => {
  const a = createProjectEditors(),
    b = createProjectEditors();
  const original = { revision: 1, nextStep: '第一次修改' };
  const newer = { ...original, nextStep: '第二次修改' };
  let renders = 0;
  const drop = a.subscribe(() => renders++);
  a.setEditor('same-id', { draft: original, conflict: false });
  drop();
  const previous = a.entries();
  a.setEditor('same-id', { draft: newer, conflict: true });
  a.setEditor('same-id', null, original);
  assert.equal(renders, 1);
  assert.equal(b.entries().size, 0);
  assert.equal(previous.get('same-id').draft, original);
  assert.deepEqual(a.entries().get('same-id'), { draft: newer, conflict: true });
  a.setEditor('same-id', null, newer);
  assert.equal(a.entries().size, 0);
});

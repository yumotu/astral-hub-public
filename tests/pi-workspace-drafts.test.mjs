import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiWorkspaceDrafts } from '../web/src/pi-workspace-drafts.ts';

test('separate Pi workspace mounts do not inherit drafts, pending forks or local projects', () => {
  const a = createPiWorkspaceDrafts();
  const b = createPiWorkspaceDrafts();
  a.entries.set('same', { input: '草稿', staged: [{ id: 'staged' }], notice: { source: 'share' } });
  const key = 'same:question:before';
  const pending = a.beginFork(key);
  a.localProjects.set('same', 'project-1');
  a.rows.push({ id: 'same', title: '草稿' });
  assert.notEqual(a.instance, b.instance);
  assert.notEqual(b.beginFork(key), pending);
  assert.equal(b.entries.size + b.localProjects.size + b.rows.length, 0);
});

const key = 'original:question:before';
const draft = (input = '', staged = []) => ({ input, staged, pending: null });
for (const state of ['untouched', 'edited', 'cleared', 'attachment', 'sent']) {
  test('Pi fork replay respects destination state: ' + state, () => {
    const workspace = createPiWorkspaceDrafts();
    const id = workspace.beginFork(key);
    const initial = draft('最初的提问', [{ id: 'old' }]);
    const typed = draft('本机补写');
    const attached = draft('', [{ id: 'new' }]);
    if (state === 'untouched') workspace.entries.set(id, draft());
    if (state === 'attachment') workspace.remember(id, attached);
    else if (state !== 'untouched') workspace.remember(id, typed);
    if (state === 'cleared' || state === 'sent') workspace.remember(id, draft());
    assert.equal(workspace.beginFork(key), id);
    const outcome = workspace.finishFork(key, id, initial);
    assert.equal(outcome, state === 'untouched' ? 'initialized' : 'preserved');
    assert.deepEqual(workspace.entries.get(id),
      { untouched: initial, edited: typed, attachment: attached }[state]);
    assert.notEqual(workspace.beginFork(key), id);
    assert.equal(workspace.finishFork(key, id, initial), 'stale');
  });
}
test('removing either end invalidates an unfinished fork receipt', () => {
  for (const source of [true, false]) {
    const workspace = createPiWorkspaceDrafts();
    const id = workspace.beginFork(key);
    workspace.forgetForks(source ? 'original' : id);
    assert.equal(workspace.finishFork(key, id, draft('old')), 'stale');
    assert.equal(workspace.entries.size, 0);
  }
});

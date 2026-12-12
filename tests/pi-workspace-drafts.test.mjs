import assert from 'node:assert/strict';
import test from 'node:test';
import { createPiWorkspaceDrafts } from '../web/src/pi-workspace-drafts.ts';

test('separate Pi workspace mounts do not inherit drafts, pending forks or local projects', () => {
  const a = createPiWorkspaceDrafts();
  const b = createPiWorkspaceDrafts();
  a.entries.set('same', { input: '草稿', staged: [{ id: 'staged' }], notice: { source: 'share' } });
  a.branches.set('same:question:before', 'client-1');
  a.localProjects.set('same', 'project-1');
  a.rows.push({ id: 'same', title: '草稿' });
  assert.notEqual(a.instance, b.instance);
  assert.equal(b.entries.size + b.branches.size + b.localProjects.size + b.rows.length, 0);
});

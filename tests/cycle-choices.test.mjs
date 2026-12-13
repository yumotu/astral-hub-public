import test from 'node:test';
import assert from 'node:assert/strict';
import { cycleChoices } from '../web/src/cycle-choices.ts';
import { cycleTargetValue } from '../web/src/cycle-editor.ts';
import { matchingChoices } from '../web/src/shell/choice-search.ts';

const projects = ['A01234567', 'B01234567'].map((id) => ({ id, name: '海洋观测' }));
const goals = ['goal-a', 'goal-b'].map((id) => ({ id, title: '研读' }));
const computers = ['east', 'west'].map((deviceId) => ({
  deviceId,
  deviceName: '工作站',
  projectId: 'coast-12345678',
  projectName: '海洋观测',
  online: deviceId === 'east',
}));

test('Cycle targets keep unique visible names through reorder, overlap and connectivity changes', () => {
  const catalog = cycleChoices(
    { projectId: 'P1', projectName: '海洋观测' },
    projects,
    computers,
    goals,
  );
  const other = cycleChoices(
    { projectId: 'P1', projectName: '海洋观测' },
    [...projects].reverse(),
    [...computers].reverse().map((c) => ({ ...c, online: true })),
    [...goals].reverse(),
  );
  for (const key of ['targets', 'links']) {
    assert.equal(new Set(other[key].map((c) => c.label)).size, other[key].length);
    for (const item of catalog[key]) {
      const next = other[key].find((i) => i.value === item.value);
      assert.equal(item.label.replace('（离线）', ''), next.label);
    }
  }
  assert.equal(matchingChoices(catalog.targets, 'B01234567')[0].value, 'server:B01234567');
  assert.equal(matchingChoices(catalog.links, '复习').length, 0);
  assert.equal(matchingChoices(catalog.links, '研读 goal-a')[0].value, 'goal-a');
});

test('A catalog entry maps to one exact target and grants no extra permissions', () => {
  const { targets, links } = cycleChoices(null, projects, computers, []);
  for (const entry of targets) assert.equal(cycleTargetValue(entry.target), entry.value);
  assert.deepEqual(targets.find((c) => c.value === 'server:').target, {
    kind: 'server',
    runtime: 'Pi',
    projectId: null,
  });
  assert.equal(links.length, 1);
  assert.equal(links[0].value, '');
  assert.deepEqual(
    targets.filter((c) => c.target.kind === 'computer').map((c) => c.target),
    computers.map(({ deviceId, projectId }) => ({
      kind: 'computer',
      deviceId,
      projectId,
      access: 'read',
      execute: false,
    })),
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { captureFinder, findProjects, projectLabels } from '../web/src/project-finder.ts';

test('project captures match visible title and text locally, keeping original text, order and IDs', () => {
  const first = { id: 'opaque', projectId: 'private', title: '星屿文献', text: 'ＴＣＰ\n图例 <img> [A+B]?' };
  const last = { ...first, id: 'next', text: '长'.repeat(3997) + 'Tcp' };
  const items = [first, { id: 'unrelated', title: 'TCP', text: '另一项目' }, last];
  const find = captureFinder(items);
  assert.deepEqual(find(' 星屿  tcp '), [first, last]);
  assert.equal(find('图例  <img>  [a+b]?')[0], first);
  assert.deepEqual(find('opaque'), []);
  assert.deepEqual(find('private'), []);
  assert.equal(find('　 '), items);
  assert.deepEqual(captureFinder([])('星屿'), []);
  assert.equal(first.text, 'ＴＣＰ\n图例 <img> [A+B]?');
});

const projects = Array.from({ length: 100 }, (_, i) => ({
  id: 'project-' + i,
  name: i === 99 ? '长中文名称'.repeat(28) + ' ＡＰＩ [a+b]?' : '工作台 ' + i,
  nextStep: '不能搜索的内容',
}));

test('search is literal and name-only, supports mixed scripts and preserves the directory order', () => {
  assert.deepEqual(findProjects([], 'a'), []);
  assert.deepEqual(
    findProjects(projects, '　 ').map((row) => row.project),
    projects,
  );
  assert.deepEqual(
    findProjects(projects, '  [a+b]?　Api  中文 ').map((row) => row.project),
    [projects[99]],
  );
  for (const query of ['不能搜索', 'project-', '.*', '不存在', '一'.repeat(10000)])
    assert.deepEqual(findProjects(projects, query), []);
  assert.equal(findProjects(projects, '工作台').length, 99);
  assert.equal(projects[0].id, 'project-0');
});

test('identical labels keep distinguishable ID suffixes and stable identities after sorting', () => {
  const left = { id: 'linked-left-12345678', name: ' 同名　Ａ' };
  const right = { id: 'linked-right-12345678', name: '同名 a' };
  const result = findProjects([left, right], '同名');
  assert.equal(result[0].project, left);
  assert.equal(result[1].project, right);
  assert.notEqual(result[0].suffix, result[1].suffix);
  assert.deepEqual(findProjects([right, left], 'a'), result.toReversed());
  assert.equal(findProjects([left], 'A')[0].suffix, '');
  const labels = projectLabels([left, right]);
  assert.deepEqual(labels, projectLabels([{ ...right, briefStale: true }, left]));
  assert.equal(labels.get(left.id), left.name + ' · 编号 ' + result[0].suffix);
  assert.equal(labels.get(right.id), right.name + ' · 编号 ' + result[1].suffix);
  assert.equal(projectLabels([left]).get(left.id), left.name);
});

test('stale projects stay out of results without consulting other fields', () => {
  const hidden = {
    id: 'invalid',
    briefStale: true,
    get name() {
      throw new Error('stale name');
    },
  };
  const valid = {
    id: 'valid',
    name: '可见',
    get stages() {
      throw new Error('progress read');
    },
  };
  assert.deepEqual(findProjects([hidden, valid], ''), [{ project: valid, suffix: '' }]);
});

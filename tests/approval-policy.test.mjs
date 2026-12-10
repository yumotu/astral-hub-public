import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApprovalPolicy, commandFamily } from '../server/approval-policy.mjs';
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  let time = 1000000;
  const p = createApprovalPolicy(db, () => time);
  t.after(() => db.close());
  return { p, db, tick: (n) => (time += n) };
}
const c = { target: 'pi', cwd: '/projects/a', command: 'git status --short' };
test('approval scopes bind account, conversation, environment, working directory and exact bytes', (t) => {
  const { p } = fixture(t);
  assert.equal(p.decide('a', 'one', c), null);
  p.remember('a', 'one', c, 'exact');
  assert.equal(p.decide('a', 'one', c).kind, 'rule');
  for (const [owner, conversation, command] of [
    ['b', 'one', c],
    ['a', 'two', c],
    ['a', 'one', { ...c, target: 'server' }],
    ['a', 'one', { ...c, cwd: '/projects/b' }],
    ['a', 'one', { ...c, command: 'git status --short; rm -rf /' }],
  ])
    assert.equal(p.decide(owner, conversation, command), null);
  p.save('request', p.decide('a', 'one', c));
  assert.equal(p.valid('a', 'one', 'request', c), true);
  p.set('a', 'one', { mode: 'manual' });
  assert.equal(p.valid('a', 'one', 'request', c), false);
});
test('assisted review only accepts bounded read inspections and never shell syntax, writing or external diff', (t) => {
  const { p } = fixture(t);
  p.set('a', 'one', { mode: 'assist', targets: ['pi'], minutes: 15 });
  for (const command of ['pwd', 'ls -la', 'git status --short', 'git diff --stat', 'npm --version'])
    assert.equal(p.decide('a', 'one', { ...c, command })?.kind, 'assist', command);
  for (const command of [
    'pwd; touch file',
    'pwd\ntouch file',
    'ls $(touch file)',
    'ls `touch file`',
    'ls > out',
    'node -e eval(code)',
    'npm install pkg',
    'git diff --output=foo',
    'git diff --ext-diff',
    'git show --textconv',
    'git -c core.pager=evil log',
    'git log -cevil',
    'curl http://host',
    'cat /secret',
  ])
    assert.equal(p.decide('a', 'one', { ...c, command }), null, command);
  assert.equal(p.decide('a', 'one', { ...c, target: 'server' }), null);
});
test('full access needs explicit acknowledgment, expires and invalidates already issued approvals after revocation', (t) => {
  const { p, tick } = fixture(t),
    command = { ...c, command: 'python3 install.py && npm audit' };
  assert.throws(() => p.set('a', 'one', { mode: 'full' }), { status: 400 });
  p.set('a', 'one', { mode: 'full', targets: ['pi'], minutes: 15, acknowledged: true });
  p.save('r', p.decide('a', 'one', command));
  assert.equal(p.valid('a', 'one', 'r', command), true);
  assert.equal(p.decide('a', 'one', { ...command, target: 'server' }), null);
  tick(15 * 60000);
  assert.equal(p.get('a', 'one').mode, 'manual');
  assert.equal(p.valid('a', 'one', 'r', command), false);
  p.set('a', 'one', { mode: 'full', targets: ['pi'], acknowledged: true });
  p.save('r2', p.decide('a', 'one', command));
  p.set('a', 'one', { mode: 'manual' });
  assert.equal(p.valid('a', 'one', 'r2', command), false);
});
test('similar command rules cannot broaden scripts or mutation families', (t) => {
  const { p } = fixture(t);
  p.remember('a', 'one', c, 'similar');
  assert.equal(p.decide('a', 'one', { ...c, command: 'git status --porcelain' })?.kind, 'rule');
  assert.equal(p.decide('a', 'one', { ...c, command: 'git reset --hard' }), null);
  for (const command of [
    'npm install foo',
    'node script.js',
    'sh -c command',
    'git diff > result',
  ]) {
    assert.equal(commandFamily(command), null);
    assert.throws(() => p.remember('a', 'one', { ...c, command }, 'similar'), { status: 400 });
  }
});
test('historical server rules and automatic decisions cannot authorize a root command', (t) => {
  const { p, db } = fixture(t);
  const hostCommand = { ...c, target: 'server', command: 'git diff --stat' };
  const writePolicy = db.prepare('INSERT OR REPLACE INTO host_access_policies VALUES(?,?,?)');
  const writeGrant = db.prepare('INSERT INTO host_access_grants VALUES(?,?,?,?,?,?,?,NULL)');
  for (const mode of ['assist', 'full']) {
    writePolicy.run('a', 'one', JSON.stringify({
      mode, targets: ['server'], expiresAt: null, revision: mode,
    }));
    assert.equal(p.decide('a', 'one', hostCommand), null, mode);
    assert.equal(p.get('a', 'one').mode, 'manual');
    assert.equal(p.decide('a', 'one', c), null);
  }
  const exact = createHash('sha256').update(hostCommand.command).digest('hex');
  writeGrant.run('family', 'a', 'one', 'server', hostCommand.cwd, 'family', commandFamily(hostCommand.command));
  writeGrant.run('exact', 'a', 'one', 'server', hostCommand.cwd, 'exact', exact);
  assert.equal(p.decide('a', 'one', hostCommand), null);
  assert.deepEqual(p.get('a', 'one').rules, []);
  p.save('historical', { kind: 'rule', revision: 'exact' });
  assert.equal(p.valid('a', 'one', 'historical', hostCommand), false);

  writePolicy.run('a', 'one', JSON.stringify({
    mode: 'assist', targets: ['server', 'pi'], expiresAt: null, revision: 'both',
  }));
  assert.equal(p.decide('a', 'one', c)?.kind, 'assist');
  assert.deepEqual(p.get('a', 'one').targets, ['pi']);
  assert.throws(() => p.set('a', 'one', {
    mode: 'full', targets: ['server'], acknowledged: true,
  }), { status: 400 });
  for (const choice of ['similar', 'exact', '15m', '60m', 'full'])
    assert.throws(() => p.remember('a', 'one', hostCommand, choice), { status: 400 });
});

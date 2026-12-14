import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { releasePlan } from '../scripts/verification/release-suite.mjs';

test('release suite runs each requested legacy database once before both browser checks', () => {
  const jobs = releasePlan('all', 'proof', ['0.10.0', '0.12.1', '0.10.0']);
  assert.deepEqual(jobs.map((job) => job.name), ['drill-0.10.0', 'drill-0.12.1', 'updates', 'receipts']);
  assert.deepEqual(jobs[1].args, ['scripts/verification/candidate-deploy-drill.mjs', '--baseline', '0.12.1']);
  assert.equal(jobs[2].args[1], join('proof', 'updates'));
  assert.equal(jobs[3].args[0], '--test');
  assert.equal(jobs[3].env.ASTRAL_RELEASE_ACCEPTANCE_SCREENSHOTS, join('proof', 'receipts'));
  assert.equal(releasePlan('drill', 'proof')[0].name, 'drill-0.10.0');
  assert.throws(() => releasePlan('unknown', 'proof'));
  assert.throws(() => releasePlan('receipts', 'proof', ['0.10.0']));
  assert.throws(() => releasePlan('drill', 'proof', ['']));
});

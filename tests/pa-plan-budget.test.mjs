import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budgetChoices, budgetMinutes } from '../web/src/pa-plan-budget.ts';

test('Every allowed original duration is selectable exactly once, in numeric order', () => {
  assert.deepEqual(
    budgetChoices(37, 47).filter((n) => n > 30 && n < 60),
    [37, 45, 47],
  );
  for (let current = 5; current <= 480; current++) {
    const options = budgetChoices(current);
    assert.equal(options.filter((n) => n === current).length, 1);
    assert.deepEqual(
      options,
      [...new Set(options)].sort((a, b) => a - b),
    );
    assert.ok(options.includes(30));
  }
});

test('Custom minutes accept decimal digits without silently rounding or clamping', () => {
  for (const value of [5, 13, 37, 100, 479, 480]) assert.equal(budgetMinutes(String(value)), value);
  assert.equal(budgetMinutes(' ３７ '), 37);
  for (const value of ['', ' ', '0', '4', '481', '1000', '-10', '5.5', '1e2', '3 0', '25分', '½'])
    assert.equal(budgetMinutes(value), undefined);
});

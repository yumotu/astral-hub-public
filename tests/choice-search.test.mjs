import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingChoices, pickerBounds } from '../web/src/shell/choice-search.ts';

test('Choice lookup matches visible names and suffixes, never hidden identifiers', () => {
  const choices = [
    { value: 'hidden-id', label: '河岸观测 · 编号 A10C' },
    { value: 'second', label: '河岸观测 · 编号 A21C', disabled: true },
    { value: 'third', label: '整理笔记' },
  ];
  assert.deepEqual(matchingChoices(choices, 'a１０c 河岸'), choices.slice(0, 1));
  assert.deepEqual(matchingChoices(choices, 'hidden-id'), []);
  assert.deepEqual(matchingChoices(choices, '河岸'), choices.slice(0, 2));
  assert.deepEqual(matchingChoices(choices, '  '), choices);
});

test('Desktop chooser flips or centers and never leaves an offset visual viewport', () => {
  const view = { top: 22, left: 70, width: 860, height: 600 };
  for (const right of [90, 741, 923]) {
    const upper = pickerBounds(view, { top: 500, bottom: 540, right }, false);
    assert.equal(upper.side, 'above');
    assert.ok(upper.top + upper.height < 500 && upper.top >= view.top);
    assert.ok(upper.left >= view.left && upper.left + upper.width <= 930);
    const lower = pickerBounds(view, { top: 70, bottom: 110, right }, false);
    assert.equal(lower.side, 'below');
    assert.ok(lower.top > 110 && lower.top + lower.height <= 622);
    const compact = pickerBounds({ ...view, height: 315 }, { top: 161, bottom: 201, right }, false);
    assert.equal(compact.side, 'center');
    assert.ok(compact.top >= view.top && compact.top + compact.height <= 337);
  }
});

test('Desktop lookup uses extra space above when a full list cannot fit below', () => {
  const view = { top: 0, left: 0, width: 1360, height: 850 };
  const place = (top) => pickerBounds(view, { top, bottom: top + 44, right: 930 }, false);
  assert.equal(place(490).side, 'above');
  assert.equal(place(490).height, 440);
  assert.equal(place(330).side, 'below');
  assert.equal(place(412).side, 'below', 'near ties keep the usual opening direction');
});

test('Mobile and touch pickers meet the visible edge above the software keyboard', () => {
  for (const width of [320, 390, 768, 1024])
    for (const height of [185, 334, 640, 844]) {
      const bounds = pickerBounds(
        { top: 56, left: 0, width, height },
        { top: 100, bottom: 144, right: 160 },
        width > 768,
      );
      assert.equal(bounds.side, 'sheet');
      assert.equal(bounds.width, Math.min(width, 560));
      assert.equal(bounds.left * 2 + bounds.width, width);
      assert.equal(bounds.top + bounds.height, 56 + height);
      assert.ok(bounds.top >= 56 && bounds.height > 0);
    }
});

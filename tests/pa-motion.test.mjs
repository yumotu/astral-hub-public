import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaMotion, paBackingSize, paQuality, paStates } from '../shared/pa-motion.mjs';

function harness() {
  let clock = 0;
  let serial = 0;
  let drawCost = 0;
  const callbacks = new Map();
  const frames = [];
  const activity = [];
  const motion = createPaMotion({
    request(callback) {
      callbacks.set(++serial, callback);
      assert.equal(callbacks.size, 1);
      return serial;
    },
    cancel(id) {
      callbacks.delete(id);
    },
    now: () => clock,
    draw(state, elapsed, count) {
      frames.push({ state, elapsed, count });
      clock += drawCost;
    },
    setActive(value) {
      activity.push(value);
    },
  });
  function step(delta = 1000 / 60) {
    clock += delta;
    const [id, callback] = callbacks.entries().next().value ?? [];
    if (callback) {
      callbacks.delete(id);
      callback(clock);
    }
  }
  return {
    motion,
    frames,
    activity,
    callbacks,
    step,
    setCost(cost) {
      drawCost = cost;
    },
  };
}

test('motion presents five states and enforces canvas size and density limits', () => {
  assert.deepEqual([...paStates], ['idle', 'listening', 'thinking', 'speaking', 'proactive']);
  for (const [tier, value] of Object.entries(paQuality)) {
    const { width, height } = paBackingSize(1400, 700, 3, tier);
    assert.deepEqual({ width, height }, { width: 512, height: 256 });
    assert.equal(paBackingSize(100, 80, 3, tier).width, 100 * value.dpr);
  }
});

test('a single frame loop cancels synchronously and resumes the current state only', () => {
  const { motion, frames, activity, callbacks, step } = harness();
  motion.update('idle', true);
  assert.equal(callbacks.size, 0);
  motion.update('thinking', true);
  motion.update('thinking', true);
  step();
  motion.update('speaking', false);
  assert.equal(callbacks.size, 0);
  step(30_000);
  assert.deepEqual(
    frames.map((entry) => entry.state),
    ['thinking'],
  );
  motion.update('speaking', true);
  step();
  motion.stop();
  assert.equal(callbacks.size, 0);
  assert.deepEqual(
    frames.map((entry) => entry.state),
    ['thinking', 'speaking'],
  );
  assert.deepEqual(activity, [true, false, true, false]);
});

test('proactive stops before 600ms and does not replay after a visibility change', () => {
  const { motion, frames, callbacks, step } = harness();
  motion.update('proactive', true);
  for (let i = 0; i < 60; i++) step();
  assert.ok(frames.length > 0);
  assert.ok(frames.every(({ elapsed }) => elapsed < 600));
  motion.update('proactive', false);
  motion.update('proactive', true);
  assert.equal(callbacks.size, 0);
});

for (const tier of ['mobile', 'low']) {
  test(`${tier} waits a full interval after recovering from a stall`, () => {
    const { motion, frames, step } = harness();
    motion.update('thinking', true, tier);
    step(16);
    step(484);
    const interval = 1000 / paQuality[tier].fps;
    step(16);
    assert.deepEqual(frames.map(({ elapsed }) => elapsed), [16, 500]);
    step(interval - 16);
    assert.equal(frames.length, 3);
    assert.equal(frames.at(-1).elapsed, 500 + interval);
  });
}

test('disposing an active field rejects late observer updates and queued callbacks', () => {
  const { motion, frames, activity, callbacks } = harness();
  motion.update('thinking', true);
  const queued = callbacks.values().next().value;
  motion.dispose();
  motion.update('speaking', true);
  queued(100);
  motion.dispose();
  assert.equal(callbacks.size, 0);
  assert.deepEqual(frames, []);
  assert.deepEqual(activity, [true, false]);
});

test('mobile is capped at 30Hz and automatic quality recovers after sustained light work', () => {
  const { motion, frames, step, setCost } = harness();
  motion.update('listening', true, 'mobile');
  for (let i = 0; i < 60; i++) step();
  assert.ok(frames.length >= 29 && frames.length <= 31);
  assert.ok(frames.every(({ count }) => count === 28));
  setCost(5);
  for (let i = 0; i < 60; i++) step(21);
  assert.equal(frames.at(-1).count, 12);
  setCost(0);
  for (let i = 0; i < 840; i++) step();
  assert.equal(frames.at(-1).count, 28);
});

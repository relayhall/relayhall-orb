import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDegradeTracker,
  createMorphController,
  recordFrameScriptTime,
  setMorphTarget,
  shouldContinueLoop,
  stepAnimTimeSec,
  stepMorph,
} from '../.test-build/nebula/morphController.js';

test('morph progresses monotonically from 0 to 1 within 1600ms', () => {
  const ctrl = createMorphController(0, 1600);
  setMorphTarget(ctrl, 1, 1000);
  let prev = 0;
  for (let t = 1016; t <= 2600; t += 16) {
    const val = stepMorph(ctrl, t);
    assert.ok(val >= prev - 1e-12, `non-monotonic at t=${t}: ${val} < ${prev}`);
    prev = val;
  }
  assert.equal(stepMorph(ctrl, 2600), 1);
});

test('empty, error, reduced-motion, still, and hidden make ZERO rAF continuation requests', () => {
  for (const state of ['empty', 'error']) {
    assert.equal(
      shouldContinueLoop({
        state,
        m: 1,
        targetM: 1,
        reducedMotion: false,
        motionSetting: 'full',
        hidden: false,
        offscreen: false,
        degradeLevel: 0,
      }),
      false,
      `${state} should stop rAF`,
    );
  }

  // Idle & working animate calmly/actively unless hidden/offscreen/reduced/still
  for (const [state, m] of [
    ['idle', 1],
    ['working', 0],
  ]) {
    assert.equal(
      shouldContinueLoop({
        state,
        m,
        targetM: m,
        reducedMotion: false,
        motionSetting: 'full',
        hidden: false,
        offscreen: false,
        degradeLevel: 0,
      }),
      true,
      `${state} with motion enabled should continue loop`,
    );
  }
  assert.equal(
    shouldContinueLoop({
      state: 'working',
      m: 0,
      targetM: 0,
      reducedMotion: true,
      motionSetting: 'full',
      hidden: false,
      offscreen: false,
      degradeLevel: 0,
    }),
    false,
  );
  assert.equal(
    shouldContinueLoop({
      state: 'working',
      m: 0,
      targetM: 0,
      reducedMotion: false,
      motionSetting: 'still',
      hidden: false,
      offscreen: false,
      degradeLevel: 0,
    }),
    false,
  );
  assert.equal(
    shouldContinueLoop({
      state: 'working',
      m: 0,
      targetM: 0,
      reducedMotion: false,
      motionSetting: 'full',
      hidden: true,
      offscreen: false,
      degradeLevel: 0,
    }),
    false,
  );
});

test('degrade ladder ignores normal <=12ms frames and steps down from 0 -> 1 -> 2 -> 3 under slow script times', () => {
  const calm = createDegradeTracker();
  let ct = 1000;
  for (let w = 0; w < 3; w++) {
    for (let f = 0; f < 11; f++) {
      ct += 110;
      recordFrameScriptTime(calm, ct, 5.5);
    }
  }
  assert.equal(calm.level, 0);

  const tracker = createDegradeTracker();
  let t = 1000;
  for (let w = 0; w < 4; w++) {
    for (let f = 0; f < 11; f++) {
      t += 110;
      recordFrameScriptTime(tracker, t, 22.0);
    }
  }
  assert.equal(tracker.level, 3);
});

test('continuous animTimeSec never snaps across 9s period boundary or non-integer harmonics', () => {
  let animTimeSec = 0;
  let lastNowMs = -1;
  let prevPh = null;
  let prevHarmonic = null;
  const PERIOD_SEC = 9;
  const TAU = Math.PI * 2;
  for (let nowMs = 0; nowMs <= 25_000; nowMs += 33) {
    animTimeSec = stepAnimTimeSec(animTimeSec, lastNowMs, nowMs, 1.15);
    lastNowMs = nowMs;
    const ph = (TAU * animTimeSec) / PERIOD_SEC;
    const arcHarmonic = Math.sin(ph * 0.85);
    if (prevPh !== null) {
      assert.ok(ph >= prevPh, `phase moved backwards at ${nowMs}ms`);
      assert.ok(ph - prevPh < 0.05, `phase jumped by ${ph - prevPh} at ${nowMs}ms`);
      assert.ok(Math.abs(arcHarmonic - prevHarmonic) < 0.05, `harmonic snapped by ${Math.abs(arcHarmonic - prevHarmonic)} at ${nowMs}ms`);
    }
    prevPh = ph;
    prevHarmonic = arcHarmonic;
  }
  assert.ok(animTimeSec > PERIOD_SEC * 2, 'should advance smoothly past multiple 9s periods without wrapping');
});

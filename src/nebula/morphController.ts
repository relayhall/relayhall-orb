import type { OrbVisualState } from '../core/orbState';

export type MotionSetting = 'full' | 'gentle' | 'still';

export interface MorphControllerState {
  m: number;
  fromM: number;
  targetM: number;
  morphStartMs: number;
  morphDurationMs: number;
  lastFrameMs: number;
  lastRenderedKey: string;
}

export function createMorphController(initialM = 1, morphDurationMs = 1600): MorphControllerState {
  return {
    m: initialM,
    fromM: initialM,
    targetM: initialM,
    morphStartMs: 0,
    morphDurationMs,
    lastFrameMs: 0,
    lastRenderedKey: '',
  };
}

export function cubicInOut(x: number): number {
  const c = x < 0 ? 0 : x > 1 ? 1 : x;
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function setMorphTarget(ctrl: MorphControllerState, targetM: number, nowMs: number): void {
  if (Math.abs(targetM - ctrl.targetM) < 0.0001) return;
  ctrl.fromM = ctrl.m;
  ctrl.targetM = targetM;
  ctrl.morphStartMs = nowMs;
}

export function stepMorph(ctrl: MorphControllerState, nowMs: number): number {
  if (Math.abs(ctrl.m - ctrl.targetM) <= 0.0001) {
    ctrl.m = ctrl.targetM;
    return ctrl.m;
  }
  const dur = Math.max(1, ctrl.morphDurationMs);
  const progress = Math.min(1, Math.max(0, (nowMs - ctrl.morphStartMs) / dur));
  const eased = cubicInOut(progress);
  ctrl.m = ctrl.fromM + (ctrl.targetM - ctrl.fromM) * eased;
  if (progress >= 1) ctrl.m = ctrl.targetM;
  return ctrl.m;
}

/**
 * Advances animation phase monotonically without modulo-period wrapping so
 * non-integer harmonic frequencies remain continuous across loop boundaries.
 */
export function stepAnimTimeSec(
  animTimeSec: number,
  lastAnimNowMs: number,
  nowMs: number,
  speedFactor: number,
): number {
  if (lastAnimNowMs < 0 || nowMs < lastAnimNowMs) {
    return (nowMs / 1000) * speedFactor;
  }
  const dtSec = Math.min(0.1, (nowMs - lastAnimNowMs) / 1000);
  return animTimeSec + dtSec * speedFactor;
}

export interface LoopDecisionInput {
  state: OrbVisualState;
  m: number;
  targetM: number;
  reducedMotion: boolean;
  motionSetting: MotionSetting;
  hidden: boolean;
  offscreen: boolean;
  degradeLevel: number;
}

/**
 * Determines whether the animation loop should schedule another requestAnimationFrame.
 * Empty, error, reduced motion, still, hidden, offscreen, or degradeLevel >= 3
 * all return false (0 rAF calls). Idle keeps a calm low-rate shimmer when motion is enabled.
 */
export function shouldContinueLoop(input: LoopDecisionInput): boolean {
  if (input.hidden || input.offscreen) return false;
  if (input.reducedMotion || input.motionSetting === 'still') return false;
  if (input.degradeLevel >= 3) return false;
  if (Math.abs(input.m - input.targetM) > 0.0005) return true;
  return input.state === 'working' || input.state === 'stale' || input.state === 'idle';
}

export interface DegradeTracker {
  windowStartMs: number;
  samplesMs: number[];
  level: number; // 0 = full, 1 = half sprites, 2 = no bloom, 3 = static
  consecutiveCoolWindows: number;
}

export function createDegradeTracker(): DegradeTracker {
  return { windowStartMs: 0, samplesMs: [], level: 0, consecutiveCoolWindows: 0 };
}

export function recordFrameScriptTime(tracker: DegradeTracker, nowMs: number, scriptMs: number): number {
  if (tracker.windowStartMs === 0) tracker.windowStartMs = nowMs;
  tracker.samplesMs.push(scriptMs);
  if (nowMs - tracker.windowStartMs >= 1000 && tracker.samplesMs.length >= 4) {
    const sorted = [...tracker.samplesMs].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length * 0.5)];
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    if (median > 12.0 || p95 > 20.0) {
      tracker.level = Math.min(3, tracker.level + 1);
      tracker.consecutiveCoolWindows = 0;
    } else if (median < 7.0 && p95 < 12.0 && tracker.level > 0) {
      tracker.consecutiveCoolWindows++;
      if (tracker.consecutiveCoolWindows >= 3) {
        tracker.level = Math.max(0, tracker.level - 1);
        tracker.consecutiveCoolWindows = 0;
      }
    } else {
      tracker.consecutiveCoolWindows = 0;
    }
    tracker.windowStartMs = nowMs;
    tracker.samplesMs = [];
  }
  return tracker.level;
}

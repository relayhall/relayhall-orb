/**
 * OrbDirector — the behaviour layer. Plain TS, no React, no GL.
 *
 * Consumes status payloads + mouse input, produces per-tick uniform data for
 * OrbEngine: blob arrays (division/merge), tentacle polyline, dodge/escape,
 * palettes/wipes, micro-life (wander, blink, sigh, drowse, heartbeat).
 *
 * World space: origin at canvas center, y up, 1 unit = min(canvasW, canvasH).
 */

import { MAX_BLOBS, TENT_POINTS } from './shaders';

export type OrbState = 'idle' | 'thinking' | 'tool-use' | 'typing' | 'waiting' | 'error';

export interface OrbAgent {
  key: string;
  label: string;
  state: 'running' | 'idle' | 'completed';
}

export interface OrbStatusPayload {
  ts: number;
  signalEnergy?: number;
  connected?: boolean;
  source?: 'ws' | 'poll' | 'mock';
  main: { state: OrbState; detail?: string };
  agents: OrbAgent[];
  harnesses?: Record<string, { busy: boolean; activeSessions?: number; label?: string }>;
}

export interface DirectorOptions {
  mode: 'full' | 'avatar';
  seed?: number;
}

/**
 * Look parameters the debug tuner can override live. The filament look is a
 * taste call the owner makes, not one the code can settle, so every lever that
 * changes it is exposed here and on the debug page as a slider — one session of
 * dragging beats a dozen rebuild-and-look rounds.
 */
export const TUNABLES = [
  'twistAmp', 'twistHz', 'morph', 'filament', 'reach', 'branch',
  'pulse', 'pulseRate', 'pulseWave', 'twistWave', 'curl',
] as const;
export type Tunable = typeof TUNABLES[number];
export type Tuning = Partial<Record<Tunable, number>>;

/** Slider bounds for the debug tuner: [min, max, step]. */
export const TUNABLE_RANGE: Record<Tunable, [number, number, number]> = {
  twistAmp: [0, 0.8, 0.01],
  twistHz: [0, 0.5, 0.005],
  morph: [0, 0.5, 0.005],
  filament: [0, 1.5, 0.01],
  reach: [0, 2, 0.01],
  branch: [0, 4, 0.05],
  pulse: [0, 1.5, 0.01],
  pulseRate: [0, 12, 0.1],
  pulseWave: [0, 40, 0.5],
  twistWave: [0, 20, 0.25],
  curl: [0, 0.6, 0.005],
};

interface Palette { edge: [number, number, number]; core: [number, number, number]; }

const PALETTES: Record<OrbState, Palette> = {
  idle: { edge: [0.0, 0.83, 0.67], core: [0.0, 0.83, 1.0] },
  thinking: { edge: [0.6, 0.4, 1.0], core: [1.0, 0.84, 0.0] },
  'tool-use': { edge: [0.0, 0.67, 1.0], core: [0.88, 0.94, 1.0] },
  typing: { edge: [0.0, 0.8, 0.53], core: [0.5, 1.0, 0.82] },
  waiting: { edge: [0.53, 0.53, 0.87], core: [1.0, 1.0, 1.0] },
  error: { edge: [1.0, 0.2, 0.2], core: [1.0, 0.4, 0.0] },
};

const CHILD_PALETTE: Palette = { edge: [0.25, 0.62, 1.0], core: [0.85, 0.93, 1.0] };
const FLASH_PALETTE: Palette = { edge: [0.5, 1.0, 0.82], core: [1.0, 1.0, 1.0] };

interface StateParams {
  energy: number;
  /**
   * Peak torsional twist in radians. NOT a rotation rate — the body twists
   * back and forth about zero (see the torsion block in SIM_FS). Coherent
   * whole-body rotation was removed outright: it read as a spinning
   * structured field and was physically nauseating to watch.
   */
  twistAmp: number;
  /** Torsion oscillation rate, Hz. Peak angular speed = twistAmp * TAU * twistHz. */
  twistHz: number;
  curl: number;
  breatheHz: number;
  /** Pull onto the filament ridges — how wiry vs cloudy the body reads. */
  filament: number;
  /** How far strong ridges stretch home radius — tendril length. */
  reach: number;
  /** Domain-warp amount in the field pass — branchiness of the web. */
  branch: number;
  /**
   * Field morph rate: how fast the web reorganises (phase units/s). This is
   * now the creature's primary motion — it is the one thing the owner liked
   * ("looking alright especially when it's changing the shape") and it
   * produces no bulk optical flow at all.
   */
  morph: number;
  /** Depth of the streaming brightness pulses running along the strands. */
  pulse: number;
  /** Outward travel rate of those pulses, rad/s. */
  pulseRate: number;
  sparkle: number;
  flicker: number;
  jitter: number;
}

const STATE_PARAMS: Record<OrbState, StateParams> = {
  idle:       { energy: 0.35, twistAmp: 0.13, twistHz: 0.055, curl: 0.10, breatheHz: 0.11, filament: 0.62, reach: 0.55, branch: 1.5, morph: 0.048, pulse: 0.35, pulseRate: 1.6, sparkle: 0, flicker: 0, jitter: 0 },
  thinking:   { energy: 0.75, twistAmp: 0.19, twistHz: 0.085, curl: 0.17, breatheHz: 0.18, filament: 0.78, reach: 0.78, branch: 1.8, morph: 0.105, pulse: 0.55, pulseRate: 2.8, sparkle: 1, flicker: 0, jitter: 0 },
  'tool-use': { energy: 0.85, twistAmp: 0.22, twistHz: 0.100, curl: 0.19, breatheHz: 0.20, filament: 0.85, reach: 0.90, branch: 2.0, morph: 0.130, pulse: 0.62, pulseRate: 3.4, sparkle: 0, flicker: 0, jitter: 0 },
  typing:     { energy: 0.70, twistAmp: 0.17, twistHz: 0.080, curl: 0.15, breatheHz: 0.17, filament: 0.72, reach: 0.72, branch: 1.7, morph: 0.095, pulse: 0.50, pulseRate: 2.6, sparkle: 0, flicker: 0, jitter: 0 },
  waiting:    { energy: 0.45, twistAmp: 0.14, twistHz: 0.060, curl: 0.11, breatheHz: 0.14, filament: 0.58, reach: 0.50, branch: 1.4, morph: 0.055, pulse: 0.38, pulseRate: 1.8, sparkle: 0, flicker: 0, jitter: 0 },
  error:      { energy: 0.90, twistAmp: 0.28, twistHz: 0.160, curl: 0.22, breatheHz: 0.30, filament: 0.90, reach: 0.95, branch: 2.3, morph: 0.190, pulse: 0.75, pulseRate: 5.0, sparkle: 0, flicker: 1, jitter: 0.35 },
};

type ChildPhase = 'spawning' | 'traveling' | 'active' | 'flash' | 'returning' | 'draining';

interface ChildBlob {
  agentKey: string;
  label: string;
  phase: ChildPhase;
  phaseAt: number;      // sim-time the phase started
  bornAt: number;
  weight: number;
  pos: [number, number];
  vel: [number, number];
  slotAngle: number;
  /** Fraction of the current max orbit radius — resolved live so a resize re-seats the child. */
  slotFactor: number;
  orbitRate: number;
  eccentricity: number;
  wobblePhase: number;
  twistPhase: number;
  twistHz: number;
  seed: number;
  missingSince: number; // -1 = present; else sim-time first seen missing/completed
  fastDrain: boolean;
}

/**
 * Control modes, not animation states. The old FSM drove a polyline that WAS the
 * recorded mouse trail, so the limb owned no body — no joints, no curvature, no
 * segment length — and none of the twelve rules in docs/TENTACLE-MOTION-SPEC.md
 * was expressible. It also never actually reached: with the cursor at rest the
 * path ran straight at it, so the touch test fired against the cursor's own
 * resting position and yanked the tip back every ~1.5 s forever. Measured on
 * dev, the tip never passed 18% of its reach.
 */
type TentPhase =
  | 'rest'        // resting stub, always present: slow sweep + quiver + twitch (rule 11)
  | 'orient'      // noticed the cursor; base slews, shaft does not extend
  | 'search'      // INVESTIGATION — a different mode, no bend propagation (rule 5)
  | 'reach'       // committed reach: travelling bend + elongation (rules 1-4)
  | 'settle'      // phase III: passive, holds the reach near the target
  | 'withdraw'    // pseudo-joint pivot away from the contact point (rules 6, 7)
  | 'invaginate'  // fold-in: latency, then the tip is drawn inside the tube (rule 8)
  | 'reextend';   // over-damped hydraulic re-emergence, 5-15x slower (rule 8)
type MouseZone = 'outside' | 'near' | 'inside';

const TAU = Math.PI * 2;
/**
 * Sim-time wrap period for shader phases. A multiple of TAU keeps every
 * integer-frequency sinusoid in the shaders continuous across the wrap, so a
 * sidebar orb left open for days never stutters or pops.
 */
const TIME_WRAP = TAU * 573; // ≈ 3600 s
/** Radial bands of the torsion standing wave — ~1 sign reversal across the body. */
const TWIST_WAVE = 5.0;
/** Spatial frequency of the streaming pulses along the radius. */
const PULSE_WAVE = 14.0;
// ---- Tentacle: geometry ----
const TENT_MAX_LEN = 1.35;        // L. Fixed station scale — matLen must NEVER exceed it.
const TENT_REST_LEN = 0.22 * TENT_MAX_LEN; // length of the initial emerging stub
const TENT_FRACTION = 0.055;      // share of main-blob particles that can join
/**
 * The chain base sits INSIDE the body, not on its surface. Rooting it at the
 * rim made the limb begin on a visible cut line; starting it among the dense
 * core particles lets the root flare blend the join instead.
 */
const TENT_ROOT_R = 0.58;
/** Below this material length the limb is stowed: no members, free to re-root. */
const TENT_STOW_LEN = 0.03;
/** Arclength over which the root fades in — the soft join. */
const TENT_ROOT_FADE = 0.085;
/** Arclength over which material shed by a retraction lets go of the shaft. */
const TENT_REFLUX = 0.16;
/** Aim is achieved by curving the chain out of a FIXED socket, so cap the total turn. */
const TENT_STEER_MAX = 2.2;       // rad
const TENT_STEER_RATE = 2.2;      // 1/s, how fast the aim is taken up
/**
 * First joint of the distal block. The fine aim channel writes only at or above
 * this index, and the distal aim loop pivots about this chain node — one
 * constant so the two cannot drift apart. Nine of thirty-two joints, the last
 * 28 % of the chain.
 */
const TENT_DIST_FIRST = Math.floor(TENT_POINTS * 0.72);
/**
 * Bound on the fine channel's total turn. It is an integrator on tip position
 * error (see distalAim), so it needs a hard clamp and anti-windup rather than
 * the arithmetic bound a proportional law would carry on its own.
 */
const TENT_FINE_MAX = 0.85;       // rad
/** Integrator gain on the distal tip-aim loop, 1/s. */
const TENT_FINE_GAIN = 6.0;
/**
 * Integrator gain on the socket-pivot aim loop, 1/s. Nearly an order of
 * magnitude below TENT_FINE_GAIN so the two nest cleanly instead of fighting.
 */
const TENT_COARSE_GAIN = 0.9;

// ---- rule 2: reach kinematics ----
/**
 * Crest half-width as a fraction of the arm's CURRENT material length.
 *
 * This used to be 0.16 × TENT_MAX_LEN — a fixed 0.216 world, so a crest 0.86
 * world wide (4σ). The arm never runs anywhere near TENT_MAX_LEN: measured on
 * the live build the material length is 0.10 while examining a cursor, 0.29
 * circling, 0.73 at its longest. The crest was therefore 1.2× the longest arm
 * ever observed and 8.4× the usual one, so the whole limb always sat inside a
 * single lobe of the gaussian and advancing the crest barely changed its shape.
 * The result was a limb with no travelling feature at all: a circle fitted to
 * the centreline left a residual of 0.11–0.65 % of arclength in every scenario,
 * which is what reads as one long arc of near-constant curvature.
 *
 * Scaling to the current length makes the crest a real localised feature at any
 * reach distance. 4σ = 0.45 L is tighter than rule 12's 0.7 L wavelength — rule
 * 12's numbers are declared aesthetic defaults with no primary source, and 0.7 L
 * is still too broad to read as a bend on an arm this short.
 */
const TENT_BEND_FRAC = 0.1125;    // 4σ = 0.45 × current material length
const TENT_BEND_SIGMA_MIN = 0.012;
/**
 * Total turn carried by the crest, held constant as the crest narrows. The old
 * constant was a curvature (2.42 rad/world) whose integral K·σ·√(2π) only came
 * out at 75° because σ was fixed; with σ tracking the arm, the amplitude has to
 * be specified as the turn itself or the crest loses all authority when short.
 */
const TENT_BEND_TURN = 1.31;      // rad = 75.1°
const TENT_CURL_K = 1.10;         // rad/world, resting curl of the un-unrolled arm
const TENT_STRAIN_MEAN = 0.60, TENT_STRAIN_SD = 0.40;
const TENT_STRAIN_MIN = -0.10, TENT_STRAIN_MAX = 1.80;
const TENT_REACH_CAP = 4.0;       // s watchdog: reach → settle regardless
const TENT_PHASE_CAP = 8.0;       // s watchdog: any transient phase → rest

// ---- rules 4/12: joint dynamics ----
const TENT_K_LIMP = 6;            // distal to the bend; ω0 = 2.45 rad/s ≈ 1 s to follow,
const TENT_K_STIFF = 90;          // which IS rule 12's successive breaking of joints
const TENT_K_SEARCH = 22;
const TENT_K_RIGID = 120;         // frozen distal unit during withdrawal
const TENT_K_FOLD = 140;          // the pseudo-joint itself
const TENT_ZETA = 0.95;
const TENT_ACT_LEAD = 0.25;       // s, activation leads the bend (rule 4)
/** Angular drag ∝ base slew: the tip trails the base and overshoots when it stops. */
const TENT_DRAG = 0.018;          // s

// ---- rules 6/7: withdrawal ----
const TENT_SHORTEN_MAX = 0.356 * TENT_MAX_LEN; // hard cap, 0.4806 world/s (rule 7)
const TENT_EXTEND_MAX = 0.55;     // world/s
const TENT_JOINT_FORM = 0.08;     // s, pseudo-joint forms in <100 ms
const TENT_JOINT_ROT = 2.0;       // rad total fold at intensity 1, spread 25/50/25
const TENT_WITHDRAW_T = 1.0;      // s (Hague 2013)

// ---- rule 8: fold-in retract ----
const TENT_LATENCY = 0.27;        // s, CONSTANT — never scaled by repeat damping (rule 10)
const TENT_INVAG_T = 0.45;        // s
/**
 * × TENT_INVAG_T. The research's ratio is 5-15× (retraction is muscular,
 * re-extension is hydraulic), which put the arm out of action for up to 7 s
 * after a touch. The owner asked for it to start following again "after a second
 * or so", so the asymmetry is kept but compressed. Deliberate deviation.
 */
const TENT_REEXT_MIN = 2.5, TENT_REEXT_MAX = 5.0;

// ---- rule 5: investigation ----
const TENT_SEARCH_BOUT = 5.0, TENT_SEARCH_BOUT_SD = 2.5;
const TENT_SEARCH_RETGT_MIN = 1.4, TENT_SEARCH_RETGT_SPAN = 0.8;
/** Per 4-joint SECTION. ±18° on each of 30 joints would coil the arm into a spiral. */
const TENT_SEARCH_SECT_A = 0.314;
const TENT_SEARCH_BASE_A = 1.571; // ±90°, applied to the BASE bearing
const TENT_SEARCH_HIT_P = 0.35;   // per re-target — biased toward actually finding you
/**
 * Search is now the MINORITY behaviour, against the spec's 4.5:1 the other way.
 * The spec ratio is the realistic one, but a limb that ignores the cursor for
 * 12 s at a stretch reads as broken rather than alive. The owner wants it
 * curious about them specifically: track, chase, poke. Search survives as an
 * occasional "lost the thread" flourish.
 */
const TENT_SEARCH_ODDS = 0.08;
/** Counts as "on the cursor" — must exceed the standoff plus tracking error, or
 * the limb decides it has lost you while it is in fact hovering right there. */
const TENT_FIND_R = 0.16;
/** Tip is on the cursor: dab at it. */
const TENT_POKE_R = 0.14;
/**
 * Seconds between dabs. At 0.55 the tip pumped in and out twice a second,
 * which is most of what read as an erratic, sprinkling tip — a poke is meant to
 * be an occasional gesture, not the resting state.
 */
const TENT_POKE_EVERY = 3.0;
const TENT_POKE_LEN = 0.030;      // world, how far a dab pushes past the target
/**
 * The limb hovers this far SHORT of the cursor rather than trying to land on
 * it. Aiming at the cursor itself meant overshooting and approaching from the
 * far side, which dragged the shaft across the cursor, tripped the mid-arm
 * contact test and threw it into a retract/re-extend loop. Hovering just short
 * also reads as more curious than a limb permanently impaled on the pointer —
 * a poke is then a deliberate gesture rather than the resting state.
 */
const TENT_STANDOFF = 0.11;

/**
 * Tracking tolerances — a hysteresis ladder, and they MUST stay strictly
 * ordered. Every one of them is measured tip-to-AIM-POINT, never tip-to-cursor.
 *
 * That distinction was the bug. The limb deliberately parks TENT_STANDOFF short
 * of the cursor, so tip-to-cursor converges to the standoff and by construction
 * can never fall below it — yet the re-chase test compared tip-to-cursor
 * against 0.13, which is smaller than the standoff the controller was aiming
 * for, and smaller still than the 0.24 it used once the idle back-off was
 * added. The set-point sat permanently outside the controller's own tolerance
 * band, so 'settle' abandoned tracking and re-launched a full whole-arm reach
 * every 0.45 s forever. Measured on the live build with the cursor nudging
 * inside a 0.02 circle: 48 reach re-commits in 30 s, one every 0.63 s, and a
 * tip-to-cursor distance of 0.19 that never came near 0.13.
 *
 * Against the aim point the error converges to ~0 and these become real
 * tolerances rather than accidental functions of the standoff.
 */
const TENT_EXAMINE_R = 0.045;     // on station: freeze the shaft, tip articulates alone
const TENT_TRACK_R = 0.085;       // drifted off station: length control resumes
const TENT_RECHASE_R = 0.17;      // lost it: commit to a fresh whole-arm reach
/**
 * Still engaged, even if not on station. Chasing a fast cursor legitimately
 * never settles, and gating the give-up clock on being ON STATION made the limb
 * abandon a cursor it was tracking perfectly well and go off investigating.
 * This band separates "lagging behind you" from "cannot get to you at all",
 * which is the case the give-up exits exist for — a cursor round the far side
 * of the body, where a limb on a locked socket has no reachable posture.
 */
const TENT_ENGAGED_R = 0.34;
/** Smoothing on the error the on-station decision reads. See tentTipErrSlow. */
const TENT_ERR_TAU = 0.35;        // s
/**
 * How much of the rolled resting curl survives into tracking. The curl is the
 * posture of the not-yet-unrolled arm during a reach; keeping it at full
 * strength afterwards left a standing bow that the distal aim loop had to fight
 * with its own limited authority. Measured: one run in ten never made station at
 * all, with the fine channel pinned at its 0.85 rad clamp and a residual error of
 * 0.073 it could not close. Relaxing toward a mostly-straight shaft also serves
 * the shape the owner asked for — the curvature belongs at the tip.
 */
const TENT_SETTLE_CURL = 0.25;
/**
 * How far the TIP eases back inside the tube while the cursor sits still.
 *
 * This was a 0.13 extra standoff added to the length controller's target, which
 * is a whole-shaft instruction: it drove the target to its 0.12 floor, the
 * ratio bound and the strain division then drove tentRest onto its own 0.06
 * floor, and the arm collapsed from 0.19 to a saturated 0.10 material length —
 * a 47 % loss. Worse, the shader assigns particles a material station scaled to
 * TENT_MAX_LEN, so shortening the shaft refluxes most of its particles back
 * into the body: "ease back" was rendering as "very nearly disappear".
 *
 * Folding the tip instead holds tentMatLen, keeps every particle, and moves
 * only the last stations — the mechanism already proven for contact retraction.
 */
const TENT_IDLE_FOLD = 0.055;     // world
/**
 * Seconds without a mousemove before the pointer is treated as gone.
 *
 * A stationary pointer fires no mousemove at all, so at the old 15 s a user who
 * simply stopped moving the mouse to look at the orb lost the limb entirely:
 * measured, the arm stowed at ~17 s and stayed at zero length for the rest of a
 * 35 s run. That pre-empted the whole ease-back behaviour, which is why it
 * looked half-wired. mouseleave already reports a pointer genuinely leaving the
 * canvas, so this is only a backstop and can afford to be long.
 */
const TENT_MOUSE_IDLE_T = 45;

// ---- rules 9/10/11 ----
const TENT_HABIT_STEP = 0.30;
const TENT_HABIT_TAU = 25;        // s
const TENT_HABIT_DEPTH = 0.72;    // ≈25% amplitude decrement PER poke
const TENT_QUIVER_T = 0.35;       // s (rule 11)
const TENT_QUIVER_A = 0.035;      // rad, into the last 6 joint targets at 22 Hz
/**
 * Claimed fraction of a child's 1/8 hash band, so ~7.8% of the body leaves per
 * child. At the old 0.85 three children stripped ~32% of the parent at once and
 * it visibly hollowed out; mitosis should cost the parent something, but not
 * that much.
 */
const CHILD_WEIGHT = 0.62;

/**
 * Bend propagation speed in L/s at normalised arclength u (rule 2). Flat and
 * slightly falling for the first 15%, steep monotonic acceleration, peak
 * 1.30 L/s at u = 0.6957, then passive decay to 0.40. Never reshape it — rule 2
 * is amplitude-and-time rescaling of ONE normalised curve; scale via tentVScale.
 */
function bendSpeedLs(u: number): number {
  const x = u < 0 ? 0 : u > 1 ? 1 : u;
  if (x < 0.15) return 0.45 - 0.05 * (x / 0.15);
  const y = (x - 0.15) / 0.85;
  const hump = Math.pow(y, 2.6) * Math.pow(1 - y, 1.45) / 0.07127;
  return 0.40 + 0.90 * hump;
}

/** Approximate unit normal from three uniforms — allocation-free, no Math.log. */
function gauss1(rnd: () => number): number {
  // Var(sum of 3 U(0,1)) = 0.25, so sd = 0.5 and the scale factor is 2.0.
  return (rnd() + rnd() + rnd() - 1.5) * 2.0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class OrbDirector {
  readonly mode: 'full' | 'avatar';
  private rnd: () => number;

  // Sim time (seconds, wrapped for shader use)
  private time = 0;

  // World geometry (set by resize)
  private worldW = 1;
  private worldH = 1;
  orbRadius: number;

  // Status
  private mainState: OrbState = 'idle';
  private prevPalette: Palette = PALETTES.idle;
  private wipeFront = 1; // 1 = wipe done
  private lastStatusAt = -1; // -1 = never received
  private stale = false;
  private harnessBusy = 0;

  // Main blob motion
  private wanderPos: [number, number] = [0, 0];
  private wanderTarget: [number, number] = [0, 0];
  private nextWanderAt = 0;
  private dodge: [number, number] = [0, 0];
  private dodgeVel: [number, number] = [0, 0];
  private dodgeDir: [number, number] = [0, 0];
  private dodgeLatchedMouse: [number, number] = [1e9, 1e9];
  private flinchUntil = -1;
  private flinchStart = -1;
  private escape: [number, number] = [0, 0];
  private pursuitSince = -1;
  private lastPursuitAt = -1;
  private bold = false;
  private alert = 0;
  /** Torsion oscillator phase, wrapped to [0,TAU) — only ever inside sin(). */
  private twistPhase = 0;
  /** Streaming-pulse phase, wrapped to [0,TAU) — only ever inside sin(). */
  private pulsePhase = 0;
  private fieldPhase = 0;
  private breathePhase = 0;
  private sighUntil = -1;
  private nextSighAt = 25;
  private centerPrev: [number, number] = [0, 0];
  private centerVel: [number, number] = [0, 0];

  // Micro-life
  private blinkStart = -1;
  private blinkDouble = false;
  private nextBlinkAt = 8;
  private lastActivityAt = 0;
  private drowse = 0;

  // Mouse
  private mouse: [number, number] = [1e9, 1e9];
  private mouseActive = false;
  private mouseSpeed = 0;
  /** Cursor distance accumulated since the last tick; speed is derived in tick(). */
  private mouseMovedDist = 0;
  private lastMouseAt = -1e9;
  private zone: MouseZone = 'outside';

  // ---- Tentacle: a Director-owned 32-joint turn-angle chain ----
  private tentPhase: TentPhase = 'rest';
  private tentPhaseAt = 0;
  private sulkUntil = -1;

  /**
   * World bearing of segment 0. LOCKED for the whole life of a deployment: the
   * limb grows out of one socket and only the arm moves. Letting it slew made
   * the root crawl around the body, which read as the limb sliding rather than
   * growing. A new socket is chosen only once the limb has fully stowed.
   */
  private tentRootAngle = 0;
  private tentAimAngle = 0;
  /** Accumulated aim, taken up as curvature since the socket cannot turn. */
  private tentSteer = 0;
  private tentSteerOmega = 0;     // rad/s of steer change — drives TENT_DRAG
  private tentStowed = true;
  private tentMatLen = TENT_REST_LEN; // material arclength; the fold-in HOLDS this
  private tentTipLen = TENT_REST_LEN; // spatial tip; matLen - tipLen = fold-in depth
  private tentRest = TENT_REST_LEN;   // unstrained shaft length
  private tentRestTgt = TENT_REST_LEN; // rate-limited target, never assigned directly
  private tentStrain = 0;
  private tentStrainMax = TENT_STRAIN_MEAN;
  private tentBendS = -1;         // bend crest arclength; <0 = no crest
  /** Material length the current reach was sized for; the crest's rescale factor. */
  private tentReachL = TENT_REST_LEN;
  private tentBendAmp = 0;        // signed multiplier on TENT_BEND_TURN
  private tentVScale = 1;
  private tentLead = 0;
  private tentWavePhase = 0;      // wrapped to [0,TAU) — never uTimeWrap × a variable rate

  private tentTheta = new Float32Array(TENT_POINTS);    // joint turn angle, rad
  /**
   * The posture the current motor phase wants. Kept separate from the final
   * target because the per-tick modifiers (steer, drag, quiver) must be
   * re-applied fresh every frame. Adding them straight into the target
   * integrated them at 60 Hz across the gaps between the phase's own
   * infrequent writes — search rewrites only every 2-3 s and relaxTargets
   * merely eases — which wound the arm into a spinning spiral.
   */
  private tentThetaShape = new Float32Array(TENT_POINTS);
  private tentThetaTgt = new Float32Array(TENT_POINTS);
  private tentThetaVel = new Float32Array(TENT_POINTS);
  /** Current quiver offset per joint; reseeded at 22 Hz, cleared when it ends. */
  private tentQuiverOff = new Float32Array(TENT_POINTS);
  private tentStiff = new Float32Array(TENT_POINTS);
  private tentCurl = new Float32Array(TENT_POINTS);     // rad/world, resampled per reach
  private tentPassed = new Float32Array(TENT_POINTS);   // 1 = the bend has passed
  private tentArc = new Float32Array(TENT_POINTS);      // cumulative arclength of the raw chain
  private tentRaw = new Float32Array(TENT_POINTS * 2);  // raw chain, non-uniform arclength
  /**
   * Aim is split across two weightings, which is what stops the whole limb
   * swinging every time the cursor twitches:
   *  - COARSE, proximal-weighted and slow — repositions the whole arm;
   *  - FINE, distal-weighted and fast — the tip investigating on its own.
   * Small corrections fall entirely to the fine channel so only the last part of
   * the arm moves; a large sustained change is what recruits the base.
   */
  private tentSteerW = new Float32Array(TENT_POINTS);
  private tentSteerWDist = new Float32Array(TENT_POINTS);
  /** Slow proximal component of the aim; tentSteer carries the fast residual. */
  private tentSteerCoarse = 0;
  /** 0..1, how interested it is — rises when you move the cursor, decays when you stop. */
  private tentInterest = 0;
  /**
   * The point the tip is actually asked to hold: on the root side of the cursor,
   * short of it by the standoff. Every tracking tolerance is measured against
   * this, not against the cursor.
   */
  private tentAimPt: [number, number] = [0, 0];
  /** Tip-to-aim-point distance, recomputed once per tick after the chain rebuild. */
  private tentTipErr = 0;
  /**
   * Smoothed tracking error, and the ONLY thing the on-station decision is
   * allowed to look at. The instantaneous error carries the quiver and the
   * cursor's own small movements, and those spikes were crossing the threshold:
   * measured, the error sits at 0.017-0.038 while on station but peaks at
   * 0.086-0.134, so the mode dropped out several times a run and the shaft moved
   * on every drop-out. A transient must not recruit the shaft; a sustained error
   * must. The re-chase test still uses the raw error, where responsiveness is
   * what matters.
   */
  private tentTipErrSlow = 0;
  /** False until the smoothed error has been seeded from a real cursor reading. */
  private tentErrPrimed = false;
  /** On station: the shaft is frozen and only the distal block articulates. */
  private tentExamining = false;
  /** Spatial tip fold requested by the idle ease-back, world units. */
  private tentFoldBack = 0;

  // search / withdraw / fold-in bookkeeping (scalars only)
  private searchUntil = -1;
  private searchRetargetAt = -1;
  private jointIdx = -1;
  private jointGate = 0;
  private jointSign = 1;
  private withdrawWaveS = 0;
  private intensity = 0;
  private tentHabit = 0;
  private tentSensitised = 0;
  private invagTarget = 0;
  private reextTau = 1;
  private holdUntil = -1;
  private quiverUntil = -1;
  private quiverSeedAt = 0;
  private nextTwitchRoll = 0;
  private pokeIgnoreUntil = -1;   // so repeat damping can drop frequency, not just amplitude
  private contactS = -1;
  private pokeAt = 0;             // next dab allowed at
  /**
   * Two clocks, because "lagging behind a fast cursor" and "cannot reach you at
   * all" need different evidence.
   *  - tentOnTargetAt: last time the limb was ENGAGED (within TENT_ENGAGED_R).
   *    Gates the exit to investigation.
   *  - tentOnStationAt: last time the tip actually made station. Gates the
   *    socket unlock, paired with the steer being saturated — that pairing is
   *    what identifies a cursor round the far side of the body, where a limb on
   *    a locked socket has no reachable posture at all.
   * One clock could not tell the two apart: generous enough not to abandon a
   * chase, it never expired on the far side either.
   */
  private tentOnTargetAt = 0;
  private tentOnStationAt = 0;
  /** Gave up to re-root: hold the redeployment until the socket has unlocked. */
  private tentRerootPending = false;
  /** Which way round the arm is curving while the aim is saturated; 0 = free. */
  private tentSteerSide = 0;
  private pokeUntil = -1;         // dab extension window

  /** Live look overrides from the debug tuner (empty = use the state's values). */
  tuning: Tuning = {};
  /** Preallocated scratch so applying the overrides stays allocation-free. */
  private params: StateParams = { ...STATE_PARAMS.idle };

  // Children
  private children = new Map<string, ChildBlob>();
  private slotOf = new Map<string, number>();
  private mergedKeys = new Set<string>();
  private agentMissingCounts = new Map<string, number>();
  private currentAgents: OrbAgent[] = [];

  // ---- Packed outputs (preallocated; engine uploads these directly) ----
  readonly blobPos = new Float32Array(MAX_BLOBS * 2);
  readonly blobData = new Float32Array(MAX_BLOBS * 4); // radius, weight, twistPhase, energy
  readonly blobAux = new Float32Array(MAX_BLOBS * 4);  // spawnDir.xy, bridge, twistAmp
  readonly blobEdge = new Float32Array(MAX_BLOBS * 3);
  readonly blobCore = new Float32Array(MAX_BLOBS * 3);
  readonly tentPts = new Float32Array(TENT_POINTS * 2);
  readonly out = {
    timeWrap: 0,
    curlStrength: 0.09,
    springK: 28,
    damping: 7.5,
    maxSpeed: 2.5,
    stretch: [0, 0, 0] as [number, number, number],
    jitter: 0,
    mouseWorld: [1e9, 1e9] as [number, number],
    mouseRepulse: 0,
    mouseRadius: 0.12,
    tentFrac: 0,
    tentConeDir: [1, 0] as [number, number],
    tentConeCos: -1.0, // membership is hash-only; cone kept for future use
    tentPathLen: 0,    // material arclength (uniform-arclength resampled)
    tentTipLen: 0,     // spatial tip; pathLen - tipLen = fold-in depth
    tentMaxLen: TENT_MAX_LEN,
    // The four vec4s below are mutated IN PLACE every tick, never reassigned —
    // tick() must stay allocation-free.
    /** x = bendS (<0 disables the crest), y = actLead, z = quiver, w = wavePhase. */
    tentBend: [-1, 0, 0, 0] as [number, number, number, number],
    /** x = waveAmp, y = waveK (rad/world), z = girthBase, w = girthTip. */
    tentWave: [0.010, 6.6474, 0.030, 0.008] as [number, number, number, number],
    /** x = springLimp, y = springStiff, z = dampLimp, w = dampStiff. */
    tentSpring: [9, 9, 7, 7] as [number, number, number, number],
    /** x = rootFade, y = refluxRange (both arclength, world units). */
    tentBlend: [TENT_ROOT_FADE, TENT_REFLUX, 0, 0] as [number, number, number, number],
    tentLimp: 0,       // 0..1 distal sag
    brightness: 1.1,
    alert: 0,
    twistWave: TWIST_WAVE,
    pulsePhase: 0,
    pulseWave: PULSE_WAVE,
    pulseAmt: 0.35,
    prevEdge: [0, 0.83, 0.67] as [number, number, number],
    prevCore: [0, 0.83, 1] as [number, number, number],
    wipeFront: 1,
    sparkle: 0,
    flicker: 0,
    fieldPhase: 0,
    filament: 0.62,
    reach: 0.55,
    branch: 1.5,
    // Mirrored for the debug tuner so its sliders open on what the creature is
    // actually doing rather than on an arbitrary midpoint.
    twistAmp: 0.13,
    twistHz: 0.055,
    morph: 0.048,
  };

  constructor(opts: DirectorOptions) {
    this.mode = opts.mode;
    this.rnd = mulberry32(opts.seed ?? (Math.random() * 2 ** 31) | 0);
    this.orbRadius = opts.mode === 'avatar' ? 0.34 : 0.3;
    this.nextBlinkAt = 6 + this.rnd() * 8;
    this.tentRootAngle = this.rnd() * TAU - Math.PI;
    this.tentAimAngle = this.tentRootAngle;
    this.tentStiff.fill(TENT_K_LIMP * 2);
    // The limb starts stowed: no cursor, no arm.
    this.tentMatLen = 0; this.tentTipLen = 0;
    this.tentRest = 0; this.tentRestTgt = 0;
    // Coarse share: proximal-weighted — the arm curves near its socket and the
    // rest of the shaft follows, which is how a limb emerging from a fixed point
    // reads. Zero across the distal block, so the two channels are disjoint in
    // arclength: a coarse correction cannot disturb the tip the fine loop is
    // holding on station.
    let sum = 0;
    for (let i = 1; i < TENT_POINTS; i++) {
      this.tentSteerW[i] = i >= TENT_DIST_FIRST ? 0 : Math.exp(-(i - 1) / 9);
      sum += this.tentSteerW[i];
    }
    for (let i = 1; i < TENT_POINTS; i++) this.tentSteerW[i] /= sum;
    // Fine share: confined to the last ~quarter, so investigating moves the tip
    // and leaves the shaft standing still. Rule 12 asks for an amplitude
    // envelope that grows toward the tip; the ramp is that envelope.
    let sumD = 0;
    for (let i = 1; i < TENT_POINTS; i++) {
      this.tentSteerWDist[i] = i < TENT_DIST_FIRST ? 0 : (i - TENT_DIST_FIRST + 1);
      sumD += this.tentSteerWDist[i];
    }
    for (let i = 1; i < TENT_POINTS; i++) this.tentSteerWDist[i] /= sumD;
  }

  // ------------------------------------------------------------------ inputs

  setCanvasWorld(worldW: number, worldH: number) {
    this.worldW = worldW;
    this.worldH = worldH;
  }

  /** Mouse position in world coords; call with active=false when it leaves. */
  setMouse(x: number, y: number, active: boolean) {
    const now = this.time;
    // Only ACCUMULATE distance here; the speed is derived once per tick.
    //
    // This used to divide the per-event distance by (simTime - lastMouseAt),
    // but mousemove events do not arrive on tick boundaries: every event after
    // the first in a given frame saw an elapsed time of exactly zero, was
    // clamped to 1/240 s, and reported a speed up to 240x too high. A real
    // pointer therefore read as permanently "fast", which is invisible when the
    // simulation is stepped by hand with synthetic input — and wrong in every
    // real browser.
    if (active && this.mouseActive) {
      this.mouseMovedDist += Math.hypot(x - this.mouse[0], y - this.mouse[1]);
    }
    this.mouse = [x, y];
    this.mouseActive = active;
    if (active) {
      this.lastMouseAt = now;
      this.lastActivityAt = now;
    }
  }

  private measuredEnergy = 0;
  private targetMeasuredEnergy = 0;

  applyStatus(payload: OrbStatusPayload) {
    this.targetMeasuredEnergy = Number.isFinite(payload.signalEnergy) ? Math.max(0,Math.min(1,payload.signalEnergy!)) : 0;
    this.lastStatusAt = this.time;
    this.stale = payload.connected === false;
    const before = this.mainState;
    this.setMainState(payload.main.state);
    // Running agents claim the 7 blob slots first — a long tail of idle or
    // completed entries must never hide live work behind the cap.
    const running = payload.agents.filter(a => a.state === 'running');
    const rest = payload.agents.filter(a => a.state !== 'running');
    this.currentAgents = [...running.slice(0, 7), ...rest].slice(0, 12);
    this.harnessBusy = payload.harnesses
      ? Object.values(payload.harnesses).filter(h => h && h.busy).length
      : 0;
    const childrenBefore = this.children.size;
    this.reconcileAgents();
    // Only real change counts as activity — a heartbeat payload every few
    // seconds must not keep the creature permanently awake.
    if (before !== this.mainState || this.children.size !== childrenBefore) {
      this.lastActivityAt = this.time;
    }
  }

  /** Legacy orb-state path (also used by URL param). */
  setMainState(state: OrbState) {
    if (state === this.mainState) return;
    this.prevPalette = PALETTES[this.mainState];
    this.mainState = state;
    this.wipeFront = 0;
    this.lastActivityAt = this.time;
  }

  getMainState(): OrbState { return this.mainState; }
  getChildCount(): number { return this.children.size; }
  getTentaclePhase(): string { return this.tentPhase; }

  /** Introspection for the debug page / QA harness. */
  debugInfo() {
    return {
      state: this.mainState,
      zone: this.zone,
      tentPhase: this.tentPhase,
      tentMatLen: this.tentMatLen,
      tentTipLen: this.tentTipLen,
      tentInvag: this.tentMatLen - this.tentTipLen,
      tentBendU: this.tentMatLen > 1e-4 && this.tentBendS >= 0
        ? this.tentBendS / this.tentMatLen : -1,
      tentBendSpeedLs: this.tentBendS >= 0 && this.tentMatLen > 1e-4
        ? bendSpeedLs(this.tentBendS / this.tentMatLen) : 0,
      tentStrain: this.tentStrain,
      tentRest: this.tentRest,
      tentTipErr: this.tentTipErr,
      tentExamining: this.tentExamining,
      tentFoldBack: this.tentFoldBack,
      tentSigma: this.bendSigma(),
      tentInterest: this.tentInterest,
      tentAimPt: [this.tentAimPt[0], this.tentAimPt[1]],
      tentJoint: this.jointIdx,
      tentRootAngle: this.tentRootAngle,
      tentSteer: this.tentSteer,
      tentStowed: this.tentStowed,
      tentHabit: this.tentHabit,
      tentIntensity: this.intensity,
      searchLeft: Math.max(0, this.searchUntil - this.time),
      tentFrac: this.out.tentFrac,
      mouseActive: this.mouseActive,
      mouse: [...this.mouse],
      children: this.children.size,
      dodge: [...this.dodge],
      escape: [...this.escape],
      alert: this.alert,
      stale: this.stale,
    };
  }

  /** Snap children to current payload without replaying transitions. */
  onVisibilityResume() {
    const present = new Set(this.currentAgents.filter(a => a.state === 'running').map(a => a.key));
    for (const child of this.children.values()) {
      if (!present.has(child.agentKey) && child.phase !== 'draining') {
        child.phase = 'draining';
        child.phaseAt = this.time;
        child.fastDrain = true;
        this.mergedKeys.add(child.agentKey);
      }
    }
  }

  // ------------------------------------------------------- agent lifecycle

  private reconcileAgents() {
    const byKey = new Map(this.currentAgents.map(a => [a.key, a]));

    // Spawn: first sight of a running agent we haven't merged already.
    for (const a of this.currentAgents) {
      if (a.state !== 'running') continue;
      if (this.children.has(a.key)) {
        this.agentMissingCounts.set(a.key, 0);
        continue;
      }
      // mergedKeys keeps stale completed entries inert, but a key that is
      // running again is live work: let it divide off a fresh blob.
      this.mergedKeys.delete(a.key);
      this.spawnChild(a);
    }

    // A complete scoped snapshot is authoritative, even if no second frame arrives.
    for (const [key, child] of this.children) {
      const entry = byKey.get(key);
      const gone = !entry || entry.state !== 'running';
      if (gone) {
        const n = (this.agentMissingCounts.get(key) ?? 0) + 1;
        this.agentMissingCounts.set(key, n);
        if (child.missingSince < 0) child.missingSince = this.time;
        if (!entry || entry.state === 'completed') this.agentMissingCounts.set(key, 2);
      } else {
        this.agentMissingCounts.set(key, 0);
        child.missingSince = -1;
      }
    }
    // Forget merged keys that left the payload entirely (allows genuine respawn).
    for (const key of Array.from(this.mergedKeys)) {
      if (!byKey.has(key)) this.mergedKeys.delete(key);
    }
    // Drop bookkeeping for agents that are neither live nor tracked.
    for (const key of Array.from(this.agentMissingCounts.keys())) {
      if (!byKey.has(key) && !this.children.has(key)) this.agentMissingCounts.delete(key);
    }
  }

  private spawnChild(agent: OrbAgent) {
    if (this.children.size >= 7) return; // UI exposes the count beyond the visual cap.
    let slot = -1;
    const used = new Set(this.slotOf.values());
    for (let i = 1; i < MAX_BLOBS; i++) if (!used.has(i)) { slot = i; break; }
    if (slot < 0) return;

    const seed = this.rnd();
    const golden = 2.399963;
    const slotAngle = slot * golden + seed * 0.25;
    const child: ChildBlob = {
      agentKey: agent.key,
      label: agent.label,
      phase: 'spawning',
      phaseAt: this.time,
      bornAt: this.time,
      weight: 0,
      pos: [this.centerX(), this.centerY()],
      vel: [0, 0],
      slotAngle,
      slotFactor: 0.82 + slot * 0.025 + seed * 0.12,
      orbitRate: 0.08 + seed * 0.06,
      eccentricity: 0.9 + seed * 0.2,
      wobblePhase: seed * 6.28,
      twistPhase: seed * TAU,
      twistHz: 0.10 + seed * 0.08,
      seed,
      missingSince: -1,
      fastDrain: false,
    };
    this.children.set(agent.key, child);
    this.slotOf.set(agent.key, slot);
    this.lastActivityAt = this.time;
  }

  /**
   * Orbit radius for a child, in world units.
   *
   * World space is normalised so the SHORTER canvas axis is exactly 1.0, which
   * means the visible half-extent is only 0.5 no matter how big the canvas is.
   * The old fixed 1.9–2.6 orb-radii orbit therefore placed every child outside
   * the frame, where the screen clamp in slotPos() pinned them to the corners —
   * they read as four blobs stuck to the edges rather than babies around the
   * parent. Deriving the orbit from the actual world extent keeps them hugging
   * the body on any canvas, including the 180 px circular sidebar frame.
   */
  /** Copy the state's look params into scratch, then stamp any live overrides. */
  private applyTuning(src: StateParams): StateParams {
    const out = this.params;
    Object.assign(out, src);
    // twistWave/pulseWave are engine-wide, not per-state: reset to the defaults
    // first so clearing a slider actually restores the built-in look.
    this.out.twistWave = TWIST_WAVE;
    this.out.pulseWave = PULSE_WAVE;
    const t = this.tuning;
    for (const key of TUNABLES) {
      const v = t[key];
      if (v === undefined || !Number.isFinite(v)) continue;
      if (key === 'twistWave') this.out.twistWave = v;
      else if (key === 'pulseWave') this.out.pulseWave = v;
      else (out as unknown as Record<string, number>)[key] = v;
    }
    return out;
  }

  private maxOrbitRadius(): number {
    const shortHalf = Math.min(this.worldW, this.worldH) / 2;
    const margin = this.orbRadius * (this.mode === 'avatar' ? 0.72 : 0.55);
    return Math.max(this.orbRadius * 1.1, shortHalf - margin);
  }

  /**
   * How far the body's CENTRE may travel before the body itself leaves the
   * visible area. On the sidebar the dashboard masks the iframe to a circle
   * (`border-radius: 50%` plus `overflow: hidden` on a 180 px box), so
   * overshooting does not merely push the orb off-canvas — the mask shears the
   * leading edge off and it reads as flattened on one side.
   */
  private centerLimit() {
    return Math.max(0.01, Math.min(this.worldW, this.worldH) / 2 - this.orbRadius*1.15);
  }

  /**
   * The composed centre, bounded as a whole.
   *
   * Only `escape` used to be bounded, against a budget that assumed it was the
   * sole contributor. `dodge` reaches 0.55 orb radii — 34 px on the sidebar
   * against 29 px of headroom — so resting the cursor on the avatar sheared
   * roughly a fifth of the body off against the mask. v1 never translated the
   * body at all, so this only appeared once v2 reached the sidebar.
   *
   * Bounding the composition rather than the individual terms is the same rule
   * the joint targets follow: compose first, bound once.
   */
  /**
   * Scale factor that pulls a composed centre back inside centerLimit().
   * RADIAL, not per-axis: the sidebar mask is a circle, and clamping the axes
   * independently still lets the diagonal reach lim·√2 — measured, that left
   * 1.5 px of the body outside the mask on the 180 px avatar.
   */
  private centerScale(x: number, y: number) {
    const lim = this.centerLimit();
    const d = Math.hypot(x, y);
    return d > lim ? lim / d : 1;
  }

  private centerX() {
    const x = this.wanderPos[0] + this.dodge[0] + this.escape[0];
    const y = this.wanderPos[1] + this.dodge[1] + this.escape[1];
    return x * this.centerScale(x, y);
  }

  private centerY() {
    const x = this.wanderPos[0] + this.dodge[0] + this.escape[0];
    const y = this.wanderPos[1] + this.dodge[1] + this.escape[1];
    return y * this.centerScale(x, y);
  }

  // ------------------------------------------------------------------- tick

  tick(dt: number) {
    this.time += dt;
    const t = this.time;
    const p = STATE_PARAMS[this.mainState];

    // Staleness watchdog: dim + calm rather than freeze on the last state.
    if (this.lastStatusAt >= 0 && t - this.lastStatusAt > 30) {
      this.stale = true;
      this.currentAgents = [];
      this.onVisibilityResume();
    }

    const effectiveParams = this.applyTuning(this.stale ? STATE_PARAMS.idle : p);

    // ---- Torsion, streaming & breathing ------------------------------------
    // Both phases are oscillator inputs that only ever reach the shader inside
    // sin(), so wrapping at TAU is exactly seamless — nothing accumulates and
    // a sidebar left open for days can never ratchet.
    this.measuredEnergy += ((this.stale ? 0 : this.targetMeasuredEnergy)-this.measuredEnergy)*Math.min(dt*2,1);
    const energyBoost = 1 + this.measuredEnergy*0.35 + Math.min(this.harnessBusy, 2) * 0.1 + Math.min(this.children.size, 3) * 0.05;
    this.twistPhase = (this.twistPhase + effectiveParams.twistHz * TAU * energyBoost * dt) % TAU;
    this.pulsePhase = (this.pulsePhase + effectiveParams.pulseRate * energyBoost * dt) % TAU;
    this.breathePhase %= TAU;
    // The web itself reorganises — never the same anatomy twice.
    this.fieldPhase = (this.fieldPhase + effectiveParams.morph * energyBoost * dt) % 64;

    let breatheRate = effectiveParams.breatheHz * (1 + 0.15 * Math.sin(t * 0.13));
    if (this.mainState === 'waiting' && !this.stale) {
      // Heartbeat: double-pulse waveform via phase warp.
      breatheRate *= 1.6;
    }
    if (t > this.nextSighAt && this.tentPhase === 'rest' && this.zone === 'outside') {
      this.sighUntil = t + 1 / Math.max(breatheRate, 0.05);
      this.nextSighAt = t + 20 + this.rnd() * 20;
    }
    this.breathePhase += breatheRate * 2 * Math.PI * dt;
    const sighAmp = t < this.sighUntil ? 2.0 : 1.0;
    const breathe = 1 + Math.sin(this.breathePhase) * 0.035 * sighAmp;

    // ---- Drowse / wake -----------------------------------------------------
    const idleFor = t - this.lastActivityAt;
    const wantDrowse = this.mainState === 'idle' && this.children.size === 0 && idleFor > 120 ? 1 : 0;
    const prevDrowse = this.drowse;
    this.drowse += (wantDrowse - this.drowse) * Math.min(dt * 0.5, 1);
    if (prevDrowse > 0.5 && this.drowse < 0.5) this.alert = Math.max(this.alert, 0.5); // wake ripple

    // ---- Wander (perpetual small life) ------------------------------------
    if (t > this.nextWanderAt) {
      const dart = this.rnd() < 0.12;
      const r = this.orbRadius * (dart ? 0.045 : 0.02);
      const a = this.rnd() * 6.28;
      this.wanderTarget = [Math.cos(a) * r, Math.sin(a) * r];
      this.nextWanderAt = t + (dart ? 0.4 : 2 + this.rnd() * 2.5);
    }
    const wk = 1.2;
    this.wanderPos[0] += (this.wanderTarget[0] - this.wanderPos[0]) * Math.min(wk * dt, 1);
    this.wanderPos[1] += (this.wanderTarget[1] - this.wanderPos[1]) * Math.min(wk * dt, 1);

    // ---- Mouse zones (hysteresis) -----------------------------------------
    const cx = this.centerX();
    const cy = this.centerY();
    const mdx = this.mouse[0] - cx;
    const mdy = this.mouse[1] - cy;
    const mDist = this.mouseActive ? Math.hypot(mdx, mdy) : 1e9;
    const r = this.orbRadius;
    if (this.zone === 'inside') {
      if (mDist > r * 1.1) this.zone = mDist < r * 3.4 ? 'near' : 'outside';
    } else if (this.zone === 'near') {
      if (mDist < r * 0.95) this.zone = 'inside';
      else if (mDist > r * 3.4) this.zone = 'outside';
    } else {
      if (mDist < r * 0.95) this.zone = 'inside';
      else if (mDist < r * 3.0) this.zone = 'near';
    }
    if (t - this.lastMouseAt > TENT_MOUSE_IDLE_T) this.mouseActive = false;

    // ---- Cursor speed, derived once per tick -------------------------------
    // Distance accumulated since the last tick over the tick's own dt: correct
    // however many mousemove events the browser batched into this frame, and
    // frame-rate independent. Smoothed with a 120 ms time constant, which also
    // provides the decay when the pointer stops.
    const inst = this.mouseMovedDist / Math.max(dt, 1e-4);
    this.mouseMovedDist = 0;
    this.mouseSpeed += (inst - this.mouseSpeed) * (1 - Math.exp(-dt / 0.12));
    // Interest: snaps up the moment you move, fades over a few seconds if you
    // do not. Drives how far the TIP folds back inside the tube while you are
    // still — not the shaft's length, which is what made it read as the limb
    // giving up rather than easing off.
    const wantInterest = Math.min(this.mouseSpeed / 0.35, 1);
    this.tentInterest += (wantInterest - this.tentInterest)
      * (1 - Math.exp(-dt / (wantInterest > this.tentInterest ? 0.15 : 2.5)));

    // ---- Startle / dodge / escape -----------------------------------------
    const startle = Math.min(this.mouseSpeed / 2.0, 1);
    this.alert = Math.max(0, this.alert - dt * 0.5);

    if (this.zone === 'inside') {
      this.lastActivityAt = t;
      if (this.pursuitSince < 0) {
        this.pursuitSince = t;
        this.bold = this.rnd() < 0.15; // occasional temperament: hold ground
        this.flinchStart = t;
        this.flinchUntil = t + 0.09;
      }
      this.lastPursuitAt = t;
      this.alert = Math.min(1, this.alert + startle * 0.6 + dt * 0.8);

      // Latch dodge direction; re-aim only when the cursor moved > ~40 px.
      const moved = Math.hypot(this.mouse[0] - this.dodgeLatchedMouse[0], this.mouse[1] - this.dodgeLatchedMouse[1]);
      if (moved > 0.07) {
        const len = Math.max(mDist, 1e-4);
        this.dodgeDir = [(cx - this.mouse[0]) / len, (cy - this.mouse[1]) / len];
        this.dodgeLatchedMouse = [this.mouse[0], this.mouse[1]];
      }

      // Sustained pursuit: the home slot itself migrates (escape), tangential
      // preference so it circles away instead of corner-trapping.
      if (!this.bold && t - this.pursuitSince > 1.0) {
        const tangent: [number, number] = [-this.dodgeDir[1], this.dodgeDir[0]];
        const sgn = ((this.pursuitSince * 1000) | 0) % 2 === 0 ? 1 : -1;
        const rate = 0.3 * this.orbRadius;
        this.escape[0] += (this.dodgeDir[0] * 0.4 + tangent[0] * 0.6 * sgn) * rate * dt;
        this.escape[1] += (this.dodgeDir[1] * 0.4 + tangent[1] * 0.6 * sgn) * rate * dt;
        // Keep the orb on screen.
        const mx = Math.max(this.worldW / 2 - r * 1.2, 0.01);
        const my = Math.max(this.worldH / 2 - r * 1.2, 0.01);
        this.escape[0] = Math.max(-mx, Math.min(mx, this.escape[0]));
        this.escape[1] = Math.max(-my, Math.min(my, this.escape[1]));
      }
    } else {
      this.pursuitSince = -1;
    }
    // Escape relaxes home after being left alone for a while.
    if (this.lastPursuitAt > 0 && t - this.lastPursuitAt > 5) {
      this.escape[0] *= Math.exp(-0.35 * dt);
      this.escape[1] *= Math.exp(-0.35 * dt);
    }

    // Dodge spring: fast out (after a short flinch delay), slow overdamped home.
    const dodging = this.zone === 'inside' && !this.bold && t > this.flinchStart + 0.12;
    const dodgeTarget: [number, number] = dodging
      ? [this.dodgeDir[0] * r * 0.55, this.dodgeDir[1] * r * 0.55]
      : [0, 0];
    const dk = dodging ? 42 : 4.5;
    const dc = dodging ? 9 : 6;
    for (let i = 0; i < 2; i++) {
      this.dodgeVel[i] += (dodgeTarget[i] - this.dodge[i]) * dk * dt;
      this.dodgeVel[i] *= Math.exp(-dc * dt);
      this.dodge[i] += this.dodgeVel[i] * dt;
    }

    // Flinch: brief radius contraction before displacement.
    const flinch = t < this.flinchUntil ? 0.93 : 1.0;

    // Center velocity → squash & stretch.
    const ncx = this.centerX();
    const ncy = this.centerY();
    this.centerVel[0] = (ncx - this.centerPrev[0]) / Math.max(dt, 1e-4);
    this.centerVel[1] = (ncy - this.centerPrev[1]) / Math.max(dt, 1e-4);
    this.centerPrev = [ncx, ncy];
    const cspeed = Math.hypot(this.centerVel[0], this.centerVel[1]);
    const stretchAmt = Math.min(cspeed * 0.35, 0.3);
    const sdir: [number, number] = cspeed > 1e-3
      ? [this.centerVel[0] / cspeed, this.centerVel[1] / cspeed]
      : [1, 0];

    // ---- Tentacle ---------------------------------------------------------
    if (this.mode === 'full') this.tickTentacle(t, dt, ncx, ncy, mDist, r);

    // ---- Children ---------------------------------------------------------
    this.tickChildren(t, dt, ncx, ncy);

    // ---- Blink ------------------------------------------------------------
    let blinkDim = 0;
    const wipeActive = this.wipeFront < 1;
    if (this.blinkStart < 0 && t > this.nextBlinkAt && this.mainState !== 'error' && !wipeActive) {
      this.blinkStart = t;
      this.blinkDouble = this.rnd() < 0.15;
      this.nextBlinkAt = t + 6 + this.rnd() * 9;
    }
    if (this.blinkStart >= 0) {
      const bt = t - this.blinkStart;
      const one = (x: number) => x < 0.04 ? x / 0.04 : Math.max(0, 1 - (x - 0.04) / 0.17);
      let env = one(bt);
      if (this.blinkDouble && bt > 0.25) env = Math.max(env, one(bt - 0.25));
      blinkDim = env * 0.8;
      if (bt > (this.blinkDouble ? 0.5 : 0.25)) this.blinkStart = -1;
    }

    // ---- Wipe -------------------------------------------------------------
    if (this.wipeFront < 1) this.wipeFront = Math.min(1, this.wipeFront + dt / 0.8);

    // ---- Pack outputs -----------------------------------------------------
    const o = this.out;
    o.timeWrap = t % TIME_WRAP;
    o.fieldPhase = this.fieldPhase;
    o.filament = effectiveParams.filament * (this.stale ? 0.7 : 1);
    o.reach = effectiveParams.reach;
    o.branch = effectiveParams.branch;
    o.curlStrength = effectiveParams.curl * (this.stale ? 0.7 : 1);
    o.twistAmp = effectiveParams.twistAmp;
    o.twistHz = effectiveParams.twistHz;
    o.morph = effectiveParams.morph;
    o.jitter = effectiveParams.jitter;
    o.sparkle = effectiveParams.sparkle;
    o.flicker = effectiveParams.flicker;
    o.stretch = [sdir[0], sdir[1], stretchAmt];
    o.alert = this.alert;
    o.pulsePhase = this.pulsePhase;
    o.pulseAmt = effectiveParams.pulse * (this.stale ? 0.5 : 1);
    o.brightness = 1.15 * (1 - blinkDim) * (1 - this.drowse * 0.12) * (this.stale ? 0.75 : 1);
    o.prevEdge = this.prevPalette.edge;
    o.prevCore = this.prevPalette.core;
    o.wipeFront = this.wipeFront;

    const repulseBase = this.mode === 'avatar' ? 1.2 : 6.0;
    const inZone = this.zone === 'inside' ? 1 : this.zone === 'near' ? 0.2 : 0;
    o.mouseWorld = this.mouseActive ? [this.mouse[0], this.mouse[1]] : [1e9, 1e9];
    o.mouseRepulse = repulseBase * inZone * (1 + startle * 1.5);
    o.mouseRadius = r * 0.5;

    // Blob 0 = main.
    const mainEnergy = Math.min(1.2, effectiveParams.energy * energyBoost) * (1 - this.drowse * 0.3);
    this.blobPos[0] = ncx;
    this.blobPos[1] = ncy;
    this.blobData[0] = this.orbRadius * breathe * flinch;
    this.blobData[1] = 0; // main weight unused
    this.blobData[2] = this.twistPhase;
    this.blobData[3] = mainEnergy;
    this.blobAux[0] = 1; this.blobAux[1] = 0;
    this.blobAux[2] = 0;
    this.blobAux[3] = effectiveParams.twistAmp;
    const mp = this.stale ? PALETTES.idle : PALETTES[this.mainState];
    this.blobEdge.set(mp.edge, 0);
    this.blobCore.set(mp.core, 0);

    // Children into their fixed slots; unused slots get weight 0.
    const usedSlots = new Set<number>();
    for (const [key, child] of this.children) {
      const slot = this.slotOf.get(key)!;
      usedSlots.add(slot);
      const overflowPulse = this.children.size >= 7 && slot === 7
        ? 1 + 0.1 * Math.sin(t * 4) : 1;
      this.blobPos[slot * 2] = child.pos[0];
      this.blobPos[slot * 2 + 1] = child.pos[1];
      this.blobData[slot * 4] = this.orbRadius * 0.38 * child.eccentricity * overflowPulse;
      if (this.mode === 'avatar') {
        const limit=Math.max(0,Math.min(this.worldW,this.worldH)/2-this.blobData[slot*4]-0.02);
        const length=Math.hypot(this.blobPos[slot*2],this.blobPos[slot*2+1]);
        if(length>limit){this.blobPos[slot*2]*=limit/length;this.blobPos[slot*2+1]*=limit/length;}
      }
      this.blobData[slot * 4 + 1] = child.weight * CHILD_WEIGHT;
      this.blobData[slot * 4 + 2] = child.twistPhase;
      this.blobData[slot * 4 + 3] = child.phase === 'flash' ? 1.2 : child.phase === 'active' ? 0.85 : 0.6;
      const sd = this.spawnDirFor(child, ncx, ncy);
      this.blobAux[slot * 4] = sd[0];
      this.blobAux[slot * 4 + 1] = sd[1];
      this.blobAux[slot * 4 + 2] = child.phase === 'traveling' || child.phase === 'returning' ? 1 : 0;
      // Children are small enough that a livelier twist is charming rather
      // than nauseating — their angular extent is a fraction of the parent's.
      this.blobAux[slot * 4 + 3] = 0.30 + child.seed * 0.14;
      const pal = child.phase === 'flash' ? FLASH_PALETTE : CHILD_PALETTE;
      this.blobEdge.set(pal.edge, slot * 3);
      this.blobCore.set(pal.core, slot * 3);
    }
    for (let slot = 1; slot < MAX_BLOBS; slot++) {
      if (!usedSlots.has(slot)) {
        this.blobData[slot * 4 + 1] = 0;
        this.blobAux[slot * 4 + 2] = 0;
      }
    }
  }

  private spawnDirFor(child: ChildBlob, cx: number, cy: number): [number, number] {
    const dx = child.pos[0] - cx;
    const dy = child.pos[1] - cy;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) return [dx / len, dy / len];
    return [Math.cos(child.slotAngle), Math.sin(child.slotAngle)];
  }

  // -------------------------------------------------------------- children

  private tickChildren(t: number, dt: number, cx: number, cy: number) {
    for (const [key, child] of this.children) {
      child.twistPhase = (child.twistPhase + child.twistHz * TAU * dt) % TAU;
      const missingLong = child.missingSince >= 0
        && (this.agentMissingCounts.get(key) ?? 0) >= 2
        && t - child.missingSince > 1.5;
      const minLifePassed = t - child.bornAt > 2;

      switch (child.phase) {
        case 'spawning': {
          // Weight ramps while still overlapping the parent — the bulge forms.
          const k = Math.min(1, (t - child.phaseAt) / 1.2);
          child.weight = k;
          // Bud out of the parent's flank rather than sitting concentric with
          // it. Held at the centre, the newly-claimed wedge of particles
          // *implodes* toward the middle, which reads as the parent swallowing
          // something rather than dividing. Offsetting along the slot angle
          // also gives spawnDirFor() a real direction on the very first frame,
          // so the hash band claims the facing hemisphere immediately and the
          // bulge forms on the side the child is about to leave from.
          const bud = this.orbRadius * (0.18 + 0.82 * k);
          child.pos = [
            cx + Math.cos(child.slotAngle) * bud,
            cy + Math.sin(child.slotAngle) * bud,
          ];
          if (k >= 1) { child.phase = 'traveling'; child.phaseAt = t; }
          break;
        }
        case 'traveling': {
          const done = this.moveToward(child, this.slotPos(child, t, cx, cy), dt, 3.2);
          if (done) { child.phase = 'active'; child.phaseAt = t; }
          if (missingLong && minLifePassed) { child.phase = 'flash'; child.phaseAt = t; }
          break;
        }
        case 'active': {
          this.moveToward(child, this.slotPos(child, t, cx, cy), dt, 2.2);
          if (missingLong && minLifePassed) { child.phase = 'flash'; child.phaseAt = t; }
          break;
        }
        case 'flash': {
          // Completion flash AT the slot (creature reports done), then return.
          if (t - child.phaseAt > 0.6) { child.phase = 'returning'; child.phaseAt = t; }
          break;
        }
        case 'returning': {
          const arrived = this.moveToward(child, [cx, cy], dt, 3.6);
          if (arrived) { child.phase = 'draining'; child.phaseAt = t; }
          break;
        }
        case 'draining': {
          // Weight drains while fully overlapped — absorption hidden inside the body.
          child.pos = [cx, cy];
          const rate = child.fastDrain ? 0.25 : 0.8;
          child.weight = Math.max(0, child.weight - dt / rate);
          if (child.weight <= 0) {
            this.children.delete(key);
            this.slotOf.delete(key);
            this.mergedKeys.add(key);
          }
          break;
        }
      }
    }
  }

  private slotPos(child: ChildBlob, t: number, cx: number, cy: number): [number, number] {
    const a = child.slotAngle + t * child.orbitRate;
    const wob = 1 + 0.06 * Math.sin(t * 0.7 + child.wobblePhase);
    const d = this.maxOrbitRadius() * child.slotFactor * wob;
    let x = cx + Math.cos(a) * d * child.eccentricity;
    let y = cy + Math.sin(a) * d;
    // Children dodge the cursor too (smaller clamp).
    if (this.mouseActive) {
      const ddx = x - this.mouse[0];
      const ddy = y - this.mouse[1];
      const dd = Math.hypot(ddx, ddy);
      const rr = this.orbRadius * 0.9;
      if (dd < rr && dd > 1e-4) {
        const push = (rr - dd) * 0.5;
        x += (ddx / dd) * push;
        y += (ddy / dd) * push;
      }
    }
    // Avatar hosts may mask to a circle; reserve the child's whole radius.
    if (this.mode === 'avatar') {
      const limit = Math.max(0, Math.min(this.worldW,this.worldH)/2-this.orbRadius*0.55);
      const length = Math.hypot(x,y);
      if (length > limit) return [x*limit/length,y*limit/length];
    }
    // Keep on screen.
    const mx = this.worldW / 2 - this.orbRadius * 0.5;
    const my = this.worldH / 2 - this.orbRadius * 0.5;
    return [Math.max(-mx, Math.min(mx, x)), Math.max(-my, Math.min(my, y))];
  }

  private moveToward(child: ChildBlob, target: [number, number], dt: number, k: number): boolean {
    const kk = k; const c = 2 * Math.sqrt(k) * 0.9;
    for (let i = 0; i < 2; i++) {
      child.vel[i] += (target[i] - child.pos[i]) * kk * dt;
      child.vel[i] *= Math.exp(-c * dt);
      child.pos[i] += child.vel[i] * dt;
    }
    return Math.hypot(target[0] - child.pos[0], target[1] - child.pos[1]) < this.orbRadius * 0.15;
  }
  // -------------------------------------------------------------- tentacle

  /**
   * The limb, driven as a motor system rather than as an animation.
   *
   * It is ALWAYS deployed in full mode — a resting stub of ~1 orb radius that
   * sweeps, quivers and twitches on its own. That alone answers "it doesn't
   * feel alive": previously there was no tentacle at all unless the cursor was
   * parked next to the orb.
   */
  private tickTentacle(t: number, dt: number, cx: number, cy: number, mDist: number, r: number) {
    const n = TENT_POINTS;

    // Habituation recovery (rule 10).
    this.tentHabit *= Math.exp(-dt / TENT_HABIT_TAU);
    this.tentSensitised *= Math.exp(-dt / 40);

    const prox = this.mouseActive
      ? Math.max(0, Math.min(1, 1 - (mDist - r) / (r * 3))) : 0;

    const bx = cx + Math.cos(this.tentRootAngle) * r * TENT_ROOT_R;
    const by = cy + Math.sin(this.tentRootAngle) * r * TENT_ROOT_R;
    const aimTrue = Math.atan2(this.mouse[1] - by, this.mouse[0] - bx);

    // Where the tip is actually asked to be, and how far off it currently is.
    // Both are needed before the phase switch so 'settle' can gate on them.
    this.updateAimPoint(bx, by);
    if (this.mouseActive) {
      this.tentTipErr = Math.hypot(this.tentAimPt[0] - this.tentRaw[(n - 1) * 2],
                                   this.tentAimPt[1] - this.tentRaw[(n - 1) * 2 + 1]);
      // Seed the filter on the first tick with a cursor rather than easing into
      // it. With no cursor the raw error is a 1e9 sentinel, and letting the
      // filter relax toward that meant it had to decay nine orders of magnitude
      // when you came back — about 8 s during which the limb could not enter
      // the on-station mode at all.
      if (this.tentErrPrimed) {
        this.tentTipErrSlow += (this.tentTipErr - this.tentTipErrSlow)
          * (1 - Math.exp(-dt / TENT_ERR_TAU));
      } else {
        this.tentTipErrSlow = this.tentTipErr;
        this.tentErrPrimed = true;
      }
    } else {
      this.tentTipErr = 1e9;
      this.tentTipErrSlow = 1e9;
      this.tentErrPrimed = false;
    }

    // The limb exists for the cursor. Lose the cursor and it goes away — it is
    // meant to be a spark of interest, not a permanently waving arm.
    if (!this.mouseActive && this.tentPhase !== 'rest') this.toRest(t, 0);

    // An eight-state machine that runs for days needs a floor. 'settle' is
    // exempt: it is the tracking phase and is meant to run for as long as the
    // limb is managing to stay on you. Capping it at 8 s tore a happily
    // tracking arm back to a full stow on a timer, which is the opposite of the
    // behaviour it exists to provide.
    if (this.tentPhase !== 'rest' && this.tentPhase !== 'search'
        && this.tentPhase !== 'settle'
        && t - this.tentPhaseAt > TENT_PHASE_CAP) {
      this.tentPhase = 'rest'; this.tentPhaseAt = t; this.jointIdx = -1;
      this.tentBendS = -1; this.tentTipLen = this.tentMatLen;
    }

    let slew = 0.35, kUniform = TENT_K_LIMP * 2, zeta = TENT_ZETA;
    let waveAmp = 0.010, waveW = 2, limp = 0.25;
    let girthB = 0.030, girthT = 0.008;
    let sLimp = 9, sStiff = 9, dLimp = 7, dStiff = 7;
    // Only 'settle' can hold station; every other phase is moving the shaft on
    // purpose. Re-derived each tick so no phase can leave it latched — but the
    // previous value is kept, because the band between the two thresholds means
    // "carry on doing whatever you were doing".
    const wasExamining = this.tentExamining;
    this.tentExamining = false;

    switch (this.tentPhase) {
      // ---------------------------------------------------------------- rest
      case 'rest': {
        // Dormant. The limb withdraws into the body and releases its particles;
        // once fully stowed the socket is free to move, so the next deployment
        // can emerge somewhere else.
        this.tentRestTgt = 0;
        this.relaxTargets(dt, 0.9, true);
        waveAmp = 0.010; waveW = 2; limp = 0.55;

        if (this.tentMatLen <= TENT_STOW_LEN) {
          this.tentStowed = true;
          this.tentRerootPending = false;
          this.tentSteer = 0; this.tentSteerCoarse = 0; this.tentSteerSide = 0;
          for (let i = 0; i < n; i++) {
            this.tentTheta[i] = 0; this.tentThetaShape[i] = 0;
            this.tentThetaTgt[i] = 0; this.tentThetaVel[i] = 0;
            this.tentQuiverOff[i] = 0;
          }
        }

        if (this.zone === 'inside') { this.tryWithdraw(t, 0.9, this.tentMatLen * 0.8); break; }
        if (this.zone === 'near' && t > this.sulkUntil && this.mouseActive
            && !this.tentRerootPending) {
          // Emerging: pick the socket NOW, on the side the cursor is on, and
          // lock it for this whole deployment. The jitter keeps it from being
          // mechanically aimed — it grows toward you, not at you.
          if (this.tentStowed) {
            const toMouse = Math.atan2(this.mouse[1] - cy, this.mouse[0] - cx);
            this.tentRootAngle = toMouse + (this.rnd() - 0.5) * 1.1;
            this.tentStowed = false;
            this.tentSteer = 0; this.tentSteerCoarse = 0; this.tentSteerSide = 0;
          }
          // A fresh deployment gets a full allowance on both clocks; after that
          // only engagement and station respectively refresh them.
          this.tentOnTargetAt = t; this.tentOnStationAt = t;
          this.tentPhase = 'orient'; this.tentPhaseAt = t;
        }
        break;
      }
      // -------------------------------------------------------------- orient
      case 'orient': {
        // Noticing: a short stub pushes out of the socket and turns toward the
        // cursor before the arm commits to anything.
        this.tentAimAngle = aimTrue;
        this.tentRestTgt = TENT_REST_LEN;
        kUniform = 26;
        this.relaxTargets(dt, 1.2, true);
        waveAmp = 0.008; waveW = 3; limp = 0.30;
        if (this.zone === 'inside') { this.tryWithdraw(t, 0.9, this.tentMatLen * 0.8); break; }
        if (this.zone === 'outside') { this.toRest(t, 0); break; }
        if (t - this.tentPhaseAt > 0.6 + this.rnd() * 0.4) {
          // Noticing you and then wandering off reads as indifference, so a
          // first deployment nearly always commits to reaching for you.
          if (this.rnd() < TENT_SEARCH_ODDS) this.beginSearch(t);
          else this.beginReach(t, cx, cy);
        }
        break;
      }
      // -------------------------------------------------------------- search
      case 'search': {
        // Rule 5: investigation is a DIFFERENT motor mode, not slow reaching.
        // No bend propagation at all, and it never learns.
        this.tentBendS = -1;
        this.tentPassed.fill(1);
        this.tentStrain += (0.15 - this.tentStrain) * Math.min(dt * 2, 1);
        this.tentRestTgt = this.tentRest;
        slew = 1.5; kUniform = TENT_K_SEARCH; zeta = 0.85;
        waveAmp = 0.016; waveW = 3; limp = 0.60; girthB = 0.036; girthT = 0.012;

        if (t > this.searchRetargetAt) {
          this.searchRetargetAt = t + TENT_SEARCH_RETGT_MIN + this.rnd() * TENT_SEARCH_RETGT_SPAN;
          this.tentAimAngle = this.rnd() < TENT_SEARCH_HIT_P
            ? aimTrue + (this.rnd() - 0.5) * 0.87                                  // ±25°
            : this.tentRootAngle + (this.rnd() * 2 - 1) * TENT_SEARCH_BASE_A;      // ±90°
          // One angle per 4-joint section, divided across its joints: ±18° on
          // each of 30 joints would accumulate to 9.4 rad and coil the arm up.
          for (let sct = 0; sct < 8; sct++) {
            const a = (this.rnd() * 2 - 1) * TENT_SEARCH_SECT_A * 0.25;
            for (let i = sct * 4; i < sct * 4 + 4 && i < n; i++) {
              if (i >= 1) this.tentThetaShape[i] = a;
            }
          }
        }
        // Rule 11 idle #2: a twitch (retract-and-return) that fires more often
        // the closer the cursor gets — a cheap, convincing proximity tell.
        // It lives here rather than in a permanent resting stub: the limb only
        // exists while the cursor does, so this is where there is time to show it.
        if (t > this.nextTwitchRoll) {
          this.nextTwitchRoll = t + 0.5;
          if (this.rnd() < (0.02 + 0.16 * prox * prox) * 0.5) {
            this.beginInvaginate(t, 0.18, this.tentMatLen * 0.82, 2.6);
            break;
          }
        }
        const tipD = Math.hypot(this.mouse[0] - this.tentRaw[(n - 1) * 2],
                                this.mouse[1] - this.tentRaw[(n - 1) * 2 + 1]);
        if (this.mouseActive && tipD < TENT_FIND_R) { this.beginReach(t, cx, cy); break; }
        if (this.zone === 'inside') { this.tryWithdraw(t, 0.9, this.tentMatLen * 0.8); break; }
        if (t > this.searchUntil || this.zone === 'outside') {
          this.toRest(t, 1.2 + this.rnd() * 1.8);   // gave up; sulk
        }
        break;
      }
      // --------------------------------------------------------------- reach
      case 'reach': {
        // Rules 1-4. The bend's position IS the movement; the tip is emergent.
        // bendSpeedLs is in limb-lengths per second, so it has to be scaled by
        // the length of THIS arm. Scaling by TENT_MAX_LEN instead gave the crest
        // 1.76 world/s on an arm 0.3 world long: it crossed the whole limb in
        // about 0.2 s, against the spec's 2.4 s reach. Even a properly localised
        // crest is invisible at that speed.
        //
        // The length used is the one the reach was LAUNCHED for, not the live
        // material length. Rule 2 is a single normalised curve rescaled once per
        // gesture; measuring progress against a shaft that is still elongating
        // underneath the crest makes u crawl, and the reach then runs on until
        // the 4 s watchdog fires instead of completing in its own time.
        const u = this.tentBendS / this.tentReachL;
        const v = bendSpeedLs(u) * this.tentReachL * this.tentVScale;
        this.tentBendS += v * dt;
        this.tentLead = v * TENT_ACT_LEAD;
        this.tentAimAngle = aimTrue;
        slew = 2.0 * Math.max(0, 1 - 0.85 * u);   // rule 1: the base locks in early
        // Eased, never snapped: matLen = rest*(1+strain), so assigning a freshly
        // rolled strainMax stepped the arm's length by up to a third in a single
        // frame every time it re-committed to a chase.
        this.tentStrain += (this.tentStrainMax - this.tentStrain) * Math.min(dt * 2.5, 1);
        waveAmp = 0.004; waveW = 5; limp = 0.15;
        sLimp = 4; sStiff = 16; dLimp = 3; dStiff = 9;   // rule 4 on the particle spring
        this.writeBendTargets();
        // Keep the length under closed-loop control during the reach as well, or a
        // reach that starts while you are moving lands wherever its opening
        // estimate happened to point.
        this.trackTarget(cx, cy, 0);
        if (this.zone === 'inside') { this.tryWithdraw(t, 1.0, this.tentMatLen * 0.9); break; }
        const cs = this.contactStation();
        if (cs >= 0) { this.onContact(t, cs); break; }
        // The crest running off the real end of the arm also completes the
        // gesture: tentReachL is the length the reach was sized for, and the
        // shaft may end up shorter than that.
        if (u >= 1 || this.tentBendS > this.tentMatLen
            || t - this.tentPhaseAt > TENT_REACH_CAP) {
          this.tentPhase = 'settle'; this.tentPhaseAt = t;
        }
        break;
      }
      // -------------------------------------------------------------- settle
      case 'settle': {
        // The tracking phase: having reached you, the limb stays on you. It
        // holds station with the TIP alone and only recruits the shaft when the
        // aim point has genuinely moved out from under it.
        this.tentBendS = -1;
        this.tentAimAngle = aimTrue;

        if (this.zone === 'inside') { this.tryWithdraw(t, 1.0, this.tentMatLen * 0.9); break; }
        const cs2 = this.contactStation();
        if (cs2 >= 0) { this.onContact(t, cs2); break; }

        // Distance to the CURSOR still governs dabbing and contact — a dab is
        // aimed at you, not at the standoff point.
        const tipD = Math.hypot(this.mouse[0] - this.tentRaw[(n - 1) * 2],
                                this.mouse[1] - this.tentRaw[(n - 1) * 2 + 1]);
        const err = this.tentTipErr;
        const errSlow = this.tentTipErrSlow;

        // Three bands, with hysteresis between them, read off the SMOOTHED
        // error so a quiver burst cannot recruit the shaft.
        if (errSlow < TENT_EXAMINE_R) this.tentExamining = true;
        else if (errSlow > TENT_TRACK_R) this.tentExamining = false;
        else this.tentExamining = wasExamining;

        if (err < TENT_ENGAGED_R) this.tentOnTargetAt = t;
        if (err < TENT_TRACK_R) this.tentOnStationAt = t;

        if (this.tentExamining) {
          // ON STATION. The shaft is frozen — no length control, no posture
          // relaxation, no coarse steer (gated below on tentExamining). The
          // only things still moving are the distal aim loop, the quiver, and
          // the tip fold. This is the whole point of the phase.
          this.tentRestTgt = this.tentRest;
          kUniform = 40; waveAmp = 0.0025; waveW = 2; limp = 0.12;
          // Ease the tip back inside the tube while you are not moving. Holding
          // tentMatLen keeps every particle in the arm; shortening the shaft
          // instead refluxed most of them back into the body.
          this.tentFoldBack = TENT_IDLE_FOLD * (1 - this.tentInterest);
        } else {
          slew = 1.8; kUniform = 34; waveAmp = 0.007; waveW = 3; limp = 0.35;
          this.relaxTargets(dt, 0.5, false, TENT_SETTLE_CURL);
          this.tentFoldBack = 0;
          // On target: dab at it. The tip zone is excluded from contactStation,
          // so the tip is allowed to touch you without the arm flinching.
          if (tipD < TENT_POKE_R && t > this.pokeAt) {
            this.pokeAt = t + TENT_POKE_EVERY + this.rnd() * 2.0;
            this.pokeUntil = t + 0.30;
          }
          this.trackTarget(cx, cy, t < this.pokeUntil ? TENT_POKE_LEN : 0);
        }

        // You moved away — chase, with a floor so it cannot re-commit every
        // frame. Measured against the aim point: against the CURSOR this test
        // compared a distance that converges to the standoff (0.11, or 0.24
        // once the idle back-off was folded in) against a 0.13 radius, so it
        // fired forever and the whole arm relaunched a reach twice a second.
        if (err > TENT_RECHASE_R && t - this.tentPhaseAt > 0.45) {
          this.beginReach(t, cx, cy); break;
        }
        // Straining at the steer limit means you have gone round the far side of
        // the body, where a limb rooted at one socket genuinely cannot reach.
        // Rather than wave hopelessly it gives up, withdraws, and re-emerges
        // from a socket on your side.
        if (Math.abs(this.tentSteerCoarse) > TENT_STEER_MAX * 0.95
            && t - this.tentOnStationAt > 3.5) {
          this.toRest(t, 0.6, true); break;
        }
        // Investigation is a FAILURE mode, not a timer. While it is managing to
        // stay on you it tracks indefinitely; it only wanders off to search if
        // it has been unable to get to you for a while.
        if (t - this.tentOnTargetAt > 7) this.beginSearch(t);
        break;
      }
      // ------------------------------------------------------------ withdraw
      case 'withdraw': {
        // Rules 6/7. Apparent speed comes from ROTATION about the pseudo-joint;
        // driveRest() clamps every axial change to 0.356 L/s.
        this.jointGate = Math.min(1, this.jointGate + dt / TENT_JOINT_FORM);
        this.withdrawWaveS -= 1.2 * dt;   // may go negative so the counter-wave dies
        slew = 0; kUniform = 70; zeta = 1.1;
        waveAmp = 0.006; waveW = 6; limp = 0.10;
        sLimp = 22; sStiff = 22;
        this.writeWithdrawTargets();
        // Shorten to 72 % with a SMALL floor. The floor here was TENT_REST_LEN
        // (0.297 unstrained, ~0.34 material) — the third copy of the same
        // length-floor bug, and the one still live: two earlier copies were
        // found and fixed in trackTarget and beginReach while this one kept the
        // old behaviour. It meant a withdrawal from a short tracking arm made
        // the arm LONGER than it was before the contact.
        this.tentRestTgt = Math.max(this.tentRest * 0.72, 0.06);
        if (t - this.tentPhaseAt > TENT_WITHDRAW_T) {
          this.beginInvaginate(t, this.intensity, this.invagTarget, 0);
        }
        break;
      }
      // ---------------------------------------------------------- invaginate
      case 'invaginate': {
        // Rule 8, the owner's "snail eye" ask. tentMatLen HOLDS: the tube does not
        // shorten, the material beyond the spatial tip folds back inside it.
        this.tentRestTgt = this.tentRest;
        slew = 0.25; kUniform = 44; zeta = 1.1;
        waveAmp = 0.004; waveW = 4; limp = 0.10;
        if (t < this.tentPhaseAt + TENT_LATENCY) break;  // 270 ms of stillness first
        const rate = (this.tentMatLen - this.invagTarget) / TENT_INVAG_T;
        this.tentTipLen = Math.max(this.invagTarget, this.tentTipLen - rate * dt);
        if (this.tentTipLen <= this.invagTarget + 1e-4 && t > this.holdUntil) {
          this.tentPhase = 'reextend'; this.tentPhaseAt = t;
        }
        break;
      }
      // ------------------------------------------------------------ reextend
      case 'reextend': {
        // Rule 8's key asymmetry: retraction is muscular and fast, re-extension
        // is hydraulic and slow. A first-order lag can never overshoot, which
        // is exactly the point.
        this.tentRestTgt = this.tentRest;
        slew = 0.25; kUniform = 20; zeta = 1.35;
        waveAmp = 0.006; waveW = 2; limp = 0.30;
        this.tentTipLen += (this.tentMatLen - this.tentTipLen) * (1 - Math.exp(-dt / this.reextTau));
        if (this.tentMatLen - this.tentTipLen < 0.004) {
          this.tentTipLen = this.tentMatLen;
          // Straight back to chasing rather than through orient — the owner
          // wants it following again shortly after a touch, not re-noticing
          // them from scratch.
          if (this.mouseActive && this.zone !== 'outside') this.beginReach(t, cx, cy);
          else this.toRest(t, 0);
        }
        break;
      }
    }

    // ---- Rule 11 idle #1: quiver, Poisson rate rising with proximity ----
    if (!this.tentStowed && this.mouseActive
        && t > this.quiverUntil && this.rnd() < (0.10 + 0.55 * prox) * dt) {
      this.quiverUntil = t + TENT_QUIVER_T;
    }

    // ---- Aim by curving out of the fixed socket, in two channels ----
    // The socket cannot turn, so the turn the arm needs is taken up as
    // curvature. The COARSE channel is slow and proximal (the shaft
    // repositioning); the FINE channel is fast and confined to the distal block
    // (the tip aiming itself). The two weightings are disjoint in arclength, so
    // a coarse correction cannot disturb a tip that is holding station.
    let want = this.tentAimAngle - this.tentRootAngle;
    want = Math.atan2(Math.sin(want), Math.cos(want));
    // The wrap is shortest-angle and the clamp is symmetric, so in the
    // SATURATED region a cursor crossing the antipode of the socket bearing
    // flips the command from +MAX to -MAX — a full 2·MAX reversal off a
    // one-degree move — and the first-order lag then unwinds the arm the long
    // way round through zero. Inside the clamp `want` is continuous and the
    // shortest-angle choice is the right one, so latch the side only while
    // saturated. Both commands are equally unreachable there; the only thing
    // that matters is not swapping between them.
    if (Math.abs(want) > TENT_STEER_MAX) {
      if (this.tentSteerSide === 0) this.tentSteerSide = want >= 0 ? 1 : -1;
      want = TENT_STEER_MAX * this.tentSteerSide;
    } else {
      this.tentSteerSide = want >= 0 ? 1 : -1;
    }
    const prevSteer = this.tentSteer;
    // slew === 0 means "hold the current posture" (withdrawal). Taking it as a
    // small non-zero rate let the aim keep creeping while the arm was recoiling.
    const take = slew <= 0 ? 0 : Math.min(dt * TENT_STEER_RATE * slew, 1);
    if (!this.tentExamining) {
      if (this.tentPhase === 'settle' && this.mouseActive && this.tentMatLen > 0.05) {
        // Closed on the tip as well, pivoting at the SOCKET — the same idea as
        // distalAim one level up, and the two nest as a standard slow/fast
        // cascade (0.9 rad/s against 6.0).
        //
        // Tracking the cursor's bearing open-loop leaves a systematic offset,
        // because the tip's position is the integral of curvature along the
        // whole shaft and not the final heading. That offset fell entirely to
        // the fine channel, which has nine joints and 0.85 rad to spend: when it
        // ran out it stayed pinned and the tip simply never arrived. Measured
        // before this, one run in eight parked with the fine channel at its clamp
        // and a residual error of 0.071 it could not close.
        //
        // A cascade that BLEEDS the saturated fine excess into coarse was tried
        // first and was worse — on-station time fell from 65 % to 27-58 % because
        // each transfer moved the shape, which moved the tip, which kept the fine
        // channel saturated and the transfer running. Closing the loop is the
        // right fix; handing the bias around is not.
        const n = TENT_POINTS;
        const rx = cx + Math.cos(this.tentRootAngle) * r * TENT_ROOT_R;
        const ry = cy + Math.sin(this.tentRootAngle) * r * TENT_ROOT_R;
        let eC = Math.atan2(this.tentAimPt[1] - ry, this.tentAimPt[0] - rx)
               - Math.atan2(this.tentRaw[(n - 1) * 2 + 1] - ry,
                            this.tentRaw[(n - 1) * 2] - rx);
        eC = Math.atan2(Math.sin(eC), Math.cos(eC));
        this.tentSteerCoarse = Math.max(-TENT_STEER_MAX, Math.min(TENT_STEER_MAX,
          this.tentSteerCoarse + eC * Math.min(TENT_COARSE_GAIN * dt, 1)));
      } else {
        this.tentSteerCoarse += (want - this.tentSteerCoarse) * take * 0.22;
      }
    }
    if (this.tentPhase === 'settle' && this.mouseActive) {
      // Closed loop on where the TIP actually is (see distalAim). Everywhere
      // else the fine channel carries the residual bearing the coarse channel
      // has not taken up yet.
      this.tentSteer = this.distalAim(dt);
    } else {
      const fineWant = Math.max(-0.7, Math.min(0.7, want - this.tentSteerCoarse));
      this.tentSteer += (fineWant - this.tentSteer) * Math.min(take * 2.2, 1);
    }
    this.tentSteerOmega = (this.tentSteer - prevSteer) / Math.max(dt, 1e-4);

    // ---- Rule 11: quiver on the last 6 joints, reseeded at 22 Hz ----
    const quiv = t < this.quiverUntil ? 1 : 0;
    if (quiv) {
      if (t - this.quiverSeedAt > 1 / 22) {
        this.quiverSeedAt = t;
        for (let i = n - 6; i < n; i++) {
          this.tentQuiverOff[i] = (this.rnd() * 2 - 1) * TENT_QUIVER_A;
        }
      }
    } else if (this.tentQuiverOff[n - 1] !== 0) {
      this.tentQuiverOff.fill(0);
    }

    // ---- Compose the final joint targets ----
    // Absolute, rebuilt from scratch every tick: posture + steer + drag +
    // quiver. These three modifiers used to be added straight onto the target,
    // which integrated them across the gaps between the phase's own writes and
    // coiled the arm into a spinning spiral once a cursor appeared.
    const drag = -this.tentSteerOmega * TENT_DRAG;
    const rigidFrom = this.jointIdx >= 1 ? this.jointIdx : n;
    for (let i = 1; i < n; i++) {
      // Distal to a pseudo-joint the arm is a frozen rigid unit — it must not
      // be steered or dragged, or the "rigid" swing slowly bends.
      if (i > rigidFrom) { this.tentThetaTgt[i] = this.tentThetaShape[i]; continue; }
      const w = Math.pow(i / (n - 1), 1.5);
      this.tentThetaTgt[i] = this.tentThetaShape[i]
        + this.tentSteerW[i] * this.tentSteerCoarse
        + this.tentSteerWDist[i] * this.tentSteer
        + drag * w
        + this.tentQuiverOff[i];
    }

    // ---- The only place tentRest may change (rule 7's shortening cap) ----
    this.driveRest(dt);

    // ---- Joint spring-dampers; rule 4's stiffness ramp lives in tentStiff[] ----
    this.writeStiffness(kUniform);
    for (let i = 1; i < n; i++) {
      const k = this.tentStiff[i];
      const c = 2 * Math.sqrt(k) * zeta;
      this.tentThetaVel[i] += (this.tentThetaTgt[i] - this.tentTheta[i]) * k * dt;
      this.tentThetaVel[i] *= Math.exp(-c * dt);
      this.tentTheta[i] += this.tentThetaVel[i] * dt;
      if (!Number.isFinite(this.tentTheta[i])) { this.tentTheta[i] = 0; this.tentThetaVel[i] = 0; }
    }

    this.rebuildChain(cx, cy, r);

    // Any phase that is not deliberately folding the tip must keep it at the end,
    // or the arm reads as permanently stuck mid-fold-in once matLen grows.
    if (this.tentPhase !== 'invaginate' && this.tentPhase !== 'reextend') {
      if (this.tentExamining && this.tentFoldBack > 1e-4) {
        // The idle ease-back, expressed the way the owner asked for it: the tip
        // draws back inside the tube while the shaft holds absolutely still and
        // keeps all of its material. Eased at a fixed rate in both directions so
        // it leans in as soon as you move without snapping.
        const want = Math.max(0.04, this.tentMatLen - this.tentFoldBack);
        this.tentTipLen += (want - this.tentTipLen) * Math.min(dt * 1.6, 1);
      } else {
        this.tentTipLen += (this.tentMatLen - this.tentTipLen) * Math.min(dt * 4.0, 1);
        if (this.tentMatLen - this.tentTipLen < 1e-3) this.tentTipLen = this.tentMatLen;
      }
    }

    // Integrated and wrapped, mirroring pulsePhase: multiplying uTimeWrap by a
    // per-phase rate would pop the wave by (Δrate × uTimeWrap) on every change.
    this.tentWavePhase = (this.tentWavePhase + waveW * dt) % TAU;

    // ---- Pack (in place — no allocation) ----
    const o = this.out;
    // Stowed means genuinely gone — release every member back to the body.
    o.tentFrac = this.tentStowed ? 0 : TENT_FRACTION;
    o.tentPathLen = this.tentMatLen;
    o.tentTipLen = this.tentTipLen;
    o.tentMaxLen = TENT_MAX_LEN;
    o.tentBend[0] = this.tentBendS; o.tentBend[1] = this.tentLead;
    o.tentBend[2] = quiv;           o.tentBend[3] = this.tentWavePhase;
    o.tentWave[0] = waveAmp; o.tentWave[1] = 6.6474;
    o.tentWave[2] = girthB;  o.tentWave[3] = girthT;
    o.tentSpring[0] = sLimp; o.tentSpring[1] = sStiff;
    o.tentSpring[2] = dLimp; o.tentSpring[3] = dStiff;
    o.tentLimp = limp;
  }

  /**
   * Forward-integrate the joint chain, then resample it to UNIFORM arclength
   * into tentPts. Resampling here is what lets the shader keep using the proven
   * proportional samplePath() — no arclength table uniform, no per-particle
   * search. Allocation-free.
   */
  private rebuildChain(cx: number, cy: number, r: number) {
    const n = TENT_POINTS, segs = n - 1;
    // Material length must never exceed the shader's fixed station scale, or
    // the distal arm has no particles at all.
    const want = this.tentRest * (1 + Math.max(this.tentStrain, 0));
    const scale = want > TENT_MAX_LEN ? TENT_MAX_LEN / want : 1;
    const base = (this.tentRest / segs) * scale;

    let ang = this.tentRootAngle;
    let px = cx + Math.cos(ang) * r * TENT_ROOT_R;
    let py = cy + Math.sin(ang) * r * TENT_ROOT_R;
    this.tentRaw[0] = px; this.tentRaw[1] = py; this.tentArc[0] = 0;
    let acc = 0;
    for (let i = 1; i < n; i++) {
      ang += this.tentTheta[i];
      // Rule 3: the shaft elongates BEHIND the bend, gated by tentPassed[i].
      const seg = base * (1 + this.tentStrain * this.tentPassed[i]);
      px += Math.cos(ang) * seg; py += Math.sin(ang) * seg;
      acc += seg;
      this.tentRaw[i * 2] = px; this.tentRaw[i * 2 + 1] = py;
      this.tentArc[i] = acc;
    }
    this.tentMatLen = acc;
    if (this.tentTipLen > acc) this.tentTipLen = acc;

    this.tentPts[0] = this.tentRaw[0]; this.tentPts[1] = this.tentRaw[1];
    let seg2 = 0;
    for (let i = 1; i < n; i++) {
      const s = (i / segs) * acc;
      while (seg2 < n - 2 && this.tentArc[seg2 + 1] < s) seg2++;
      const s0 = this.tentArc[seg2], s1 = this.tentArc[seg2 + 1];
      const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
      this.tentPts[i * 2] = this.tentRaw[seg2 * 2]
        + (this.tentRaw[(seg2 + 1) * 2] - this.tentRaw[seg2 * 2]) * f;
      this.tentPts[i * 2 + 1] = this.tentRaw[seg2 * 2 + 1]
        + (this.tentRaw[(seg2 + 1) * 2 + 1] - this.tentRaw[seg2 * 2 + 1]) * f;
    }
  }

  /**
   * The crest's half-width, in world arclength. Scaled to the arm's CURRENT
   * length so the crest stays a localised feature at any reach distance; a
   * fixed width defined against TENT_MAX_LEN was wider than the entire arm at
   * every length the controller actually drives it to.
   */
  private bendSigma(): number {
    return Math.max(TENT_BEND_SIGMA_MIN, TENT_BEND_FRAC * this.tentMatLen);
  }

  /** Rule 1: a gaussian bend crest plus the unroll gate. Everything else follows. */
  private writeBendTargets() {
    const n = TENT_POINTS, sg = this.bendSigma();
    const base = this.tentRest / (n - 1);
    // Specify the crest by its TOTAL turn and divide by the width, so narrowing
    // it concentrates the same 75° instead of throwing it away.
    const k = TENT_BEND_TURN / (sg * Math.sqrt(TAU));
    for (let i = 1; i < n; i++) {
      const d = (this.tentArc[i] - this.tentBendS) / sg;
      const w = Math.exp(-0.5 * d * d);
      // passed = 1 proximal to the bend, 0 distal. It drives BOTH the unroll and
      // the elongation, so the two stay in lockstep for free.
      const z = (this.tentArc[i] - (this.tentBendS - 1.2 * sg)) / (2.4 * sg);
      const sm = z <= 0 ? 0 : z >= 1 ? 1 : z * z * (3 - 2 * z);
      const passed = 1 - sm;
      this.tentPassed[i] = passed;
      const segLen = base * (1 + this.tentStrain * passed);
      // Curvature × arclength, so the total kink is 75° at any reach distance
      // rather than scaling with segment length.
      this.tentThetaShape[i] =
        (this.tentCurl[i] * (1 - passed) + k * this.tentBendAmp * w) * segLen;
    }
  }

  /** Rule 4: activation leads the bend; everything distal to the front is limp. */
  private writeStiffness(uniformK: number) {
    const n = TENT_POINTS;
    const useRamp = this.tentBendS >= 0;
    const front = this.tentBendS + this.tentLead;
    // The activation ramp has to track the crest, or on a short arm it spans the
    // whole limb and rule 4's limp-ahead-of-the-bend never separates either.
    const ramp = Math.max(0.5 * this.bendSigma(), 0.012);
    for (let i = 1; i < n; i++) {
      let k = uniformK;
      if (useRamp) {
        const z = (this.tentArc[i] - (front - ramp)) / (2 * ramp);
        const sm = z <= 0 ? 0 : z >= 1 ? 1 : z * z * (3 - 2 * z);
        k = TENT_K_LIMP + (TENT_K_STIFF - TENT_K_LIMP) * (1 - sm);
      }
      // Outside the ramp branch on purpose, so rules 6/7 fire on every
      // withdrawal — including those entered from search, which has no crest.
      if (this.jointIdx >= 1 && i > this.jointIdx) k = TENT_K_RIGID;
      this.tentStiff[i] = k;
    }
    if (this.jointIdx >= 1) this.tentStiff[this.jointIdx] = TENT_K_FOLD;
  }

  /** Rules 6/7: rotate about the pseudo-joint, plus one counter-propagating wave. */
  private writeWithdrawTargets() {
    const n = TENT_POINTS, j = this.jointIdx;
    if (j < 1) return;
    const rot = this.jointSign * TENT_JOINT_ROT * this.intensity * this.jointGate;
    // Scaled to the arm, for the same reason the reach crest is: at a fixed
    // 0.135 world the counter-wave covered the whole limb and read as a uniform
    // bow rather than a wave running back toward the socket.
    const sg = Math.max(0.6 * this.bendSigma(), 0.015);
    for (let i = 1; i < n; i++) {
      if (i === j) { this.tentThetaShape[i] = rot * 0.50; continue; }
      if (i === j - 1 || i === j + 1) { this.tentThetaShape[i] = rot * 0.25; continue; }
      if (i > j) { this.tentThetaShape[i] = this.tentTheta[i]; continue; } // frozen rigid unit
      const d = (this.tentArc[i] - this.withdrawWaveS) / sg;
      this.tentThetaShape[i] =
        this.jointSign * 0.35 * TENT_JOINT_ROT * this.intensity * Math.exp(-0.5 * d * d);
    }
  }

  /**
   * releaseStrain=false holds the reach (settle); true lets the arm relax.
   * curlScale is how much of the rolled resting curl the posture eases toward.
   */
  private relaxTargets(dt: number, rate: number, releaseStrain: boolean, curlScale = 1) {
    const a = Math.min(dt * rate, 1);
    const base = this.tentRest / (TENT_POINTS - 1);
    for (let i = 1; i < TENT_POINTS; i++) {
      const rest = this.tentCurl[i] * curlScale * base;
      this.tentThetaShape[i] += (rest - this.tentThetaShape[i]) * a;
      this.tentPassed[i] = 1;
    }
    if (releaseStrain) this.tentStrain += (0 - this.tentStrain) * a;
  }

  /**
   * The point the tip is asked to hold: on the root side of the cursor, short
   * of it by the standoff. Written into tentAimPt in place.
   *
   * There is exactly one definition of the standoff and one of the aim point,
   * and both the length controller and every tracking tolerance read them from
   * here. They used to be spelled out separately in trackTarget and beginReach
   * with DIFFERENT standoffs — beginReach sized the arm for a bare 0.11 while
   * trackTarget immediately resized it for 0.11 plus the idle back-off — so a
   * reach handed over to a controller that disagreed with it about where the
   * tip belonged, and the arm hunted between the two.
   */
  private updateAimPoint(rx: number, ry: number) {
    const dx = this.mouse[0] - rx, dy = this.mouse[1] - ry;
    const d = Math.hypot(dx, dy);
    const want = Math.max(d - TENT_STANDOFF, 0.12);
    if (d < 1e-6) { this.tentAimPt[0] = rx; this.tentAimPt[1] = ry; return; }
    this.tentAimPt[0] = rx + (dx / d) * want;
    this.tentAimPt[1] = ry + (dy / d) * want;
  }

  /**
   * Point the tip at the aim point using the distal block alone.
   *
   * The fine channel used to be driven by the residual BEARING of the cursor
   * from the socket, which is an open-loop proxy: where the tip ends up depends
   * on the integral of curvature along the whole shaft, so matching the bearing
   * never actually put the tip anywhere in particular. This closes the loop on
   * the tip's own position instead.
   *
   * The correction is the rotation the distal block needs about its first node
   * to bring its far end onto the target — a 1-DOF, well-conditioned solve, and
   * by construction it moves only the joints at or above TENT_DIST_FIRST.
   * Integrating it (rather than applying it proportionally) is what drives the
   * steady-state error to zero, which is the "more precise" the tip was missing;
   * the clamp plus the anti-windup guard keep the integrator bounded.
   *
   * Returns the new absolute value for tentSteer. It stays an absolute term in
   * the target composition — nothing here is added onto tentThetaTgt.
   */
  private distalAim(dt: number): number {
    const n = TENT_POINTS, p = TENT_DIST_FIRST;
    const pxp = this.tentRaw[p * 2], pyp = this.tentRaw[p * 2 + 1];
    const tx = this.tentRaw[(n - 1) * 2], ty = this.tentRaw[(n - 1) * 2 + 1];
    // Degenerate while the arm is barely out of its socket: the distal block has
    // no lever arm and the angle is noise.
    if (Math.hypot(tx - pxp, ty - pyp) < 1e-3) return this.tentSteer;
    let e = Math.atan2(this.tentAimPt[1] - pyp, this.tentAimPt[0] - pxp)
          - Math.atan2(ty - pyp, tx - pxp);
    e = Math.atan2(Math.sin(e), Math.cos(e));
    let s = this.tentSteer + e * Math.min(TENT_FINE_GAIN * dt, 1);
    if (s > TENT_FINE_MAX) s = TENT_FINE_MAX;
    else if (s < -TENT_FINE_MAX) s = -TENT_FINE_MAX;
    return s;
  }

  /**
   * Keep the shaft as long as it needs to be to hold the tip on the cursor.
   * `extra` pushes past it for a dab. Everything still goes through
   * tentRestTgt, so driveRest's rate limits (rule 7) still apply and the arm
   * grows and shrinks at a believable speed rather than snapping.
   */
  private trackTarget(cx: number, cy: number, extra: number) {
    const strain = Math.max(this.tentStrain, 0);
    const n = TENT_POINTS;
    // Close the loop on where the tip ACTUALLY is. A straight-line estimate of
    // the required length always falls short, because the shaft carries the
    // steer curvature, the resting curl and the travelling wave — the tip ends
    // up well inside the radius the arclength would suggest. Feeding the real
    // deficit back converges regardless of how curved it happens to be.
    const rx = cx + Math.cos(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    const ry = cy + Math.sin(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    const tipReach = Math.hypot(this.tentRaw[(n - 1) * 2] - rx,
                                this.tentRaw[(n - 1) * 2 + 1] - ry);
    // The one aim point, already computed this tick. The idle ease-back is NOT
    // in here any more: it was a whole-shaft instruction, and it drove this
    // target onto its 0.12 floor and then tentRest onto its own 0.06 floor, so
    // "ease back" collapsed the arm to a stub. It is a tip fold now.
    const want = Math.hypot(this.tentAimPt[0] - rx, this.tentAimPt[1] - ry);
    // Deadband. Without it every small cursor movement rescaled every segment,
    // so the whole shaft crept in and out — motion along the arm rather than a
    // wave, but still the entire limb moving when only the tip should be busy.
    let deficit = want - tipReach;
    if (Math.abs(deficit) < 0.03) deficit = 0;
    // Half gain, and hard-bounded to a sane multiple of the straight-line
    // distance. Adding arclength to a CURVED arm buys less than 1:1 in radial
    // reach, and the extra length curves it further still — at unit gain that
    // is positive feedback, and the arm ran away to 2.5x the length it needed,
    // curled over and started tripping its own mid-shaft contact test.
    const matWanted = this.tentMatLen + deficit * 0.5 + extra;
    const cap = 0.95 * TENT_MAX_LEN / (1 + strain);
    // The ratio bound exists only to stop the runaway, so it must leave headroom
    // for curvature: a curved arm needs more arclength than the straight-line
    // distance to put its tip on the target.
    const bounded = Math.max(0.55 * want, Math.min(1.6 * want, matWanted));
    // The floor is on the UNSTRAINED length, and it has to be small. It used to
    // be 0.22*TENT_MAX_LEN — the resting-stub length — which at a typical strain
    // of 0.7 forced a 0.50 material arm regardless of the target. The controller
    // could never shorten below roughly twice what it needed, so the tip
    // permanently overshot the cursor and swept past it.
    this.tentRestTgt = Math.max(0.06, Math.min(cap, bounded / (1 + strain)));
  }

  /** Rule 7: the only place tentRest changes. Shortening is the clamped direction. */
  private driveRest(dt: number) {
    const d = this.tentRestTgt - this.tentRest;
    this.tentRest += d > 0
      ? Math.min(d, TENT_EXTEND_MAX * dt)
      : Math.max(d, -TENT_SHORTEN_MAX * dt);
  }

  /**
   * Nearest station the cursor is touching; root and the curious tip excluded.
   * The tip exclusion has to be comfortably wider than the 0.035 contact radius
   * or the limb trips its own flinch every time it pokes at the cursor, which
   * left it cycling touch → retract → re-extend → touch forever.
   */
  private contactStation(): number {
    if (!this.mouseActive || this.tentMatLen < 0.20) return -1;
    if (this.time < this.pokeIgnoreUntil) return -1;
    // A touch is YOU moving the cursor onto the arm — not the arm drifting onto
    // a cursor that has been sitting still. Without this the limb kept walking
    // into a parked pointer and flinching at it, which is what made the tip look
    // erratic: it spent most of its time retracting and re-extending rather
    // than tracking.
    if (this.mouseSpeed < 0.10) return -1;
    const n = TENT_POINTS;
    // If the TIP is on the cursor, this is the limb poking you, not you
    // touching its shaft — whatever the arclength bookkeeping says.
    const tipD = Math.hypot(this.mouse[0] - this.tentRaw[(n - 1) * 2],
                            this.mouse[1] - this.tentRaw[(n - 1) * 2 + 1]);
    if (tipD < TENT_POKE_R) return -1;
    const tipCut = this.tentTipLen - 0.15;
    for (let i = 1; i < n - 1; i++) {
      const s = this.tentArc[i];
      if (s < 0.06 || s > tipCut) continue;
      const dx = this.mouse[0] - this.tentRaw[i * 2];
      const dy = this.mouse[1] - this.tentRaw[i * 2 + 1];
      if (dx * dx + dy * dy < 0.035 * 0.035) return i;
    }
    return -1;
  }

  private arcToIndex(s: number): number {
    let best = 1;
    for (let i = 1; i < TENT_POINTS; i++) if (this.tentArc[i] <= s) best = i;
    return Math.max(1, Math.min(TENT_POINTS - 2, best));
  }

  /**
   * `reroot` means the limb gave up because its socket is on the wrong side.
   * Without it the sulk timer expired long before the retraction finished —
   * shortening is capped at 0.48 world/s (rule 7), so stowing a 0.5-long arm
   * takes about a second — and the limb redeployed from the SAME locked socket,
   * failed again, and gave up again. Measured: three full withdraw/redeploy
   * cycles before one retraction happened to complete. This holds the
   * redeployment until the socket has actually unlocked.
   */
  private toRest(t: number, sulk: number, reroot = false) {
    this.tentPhase = 'rest'; this.tentPhaseAt = t;
    this.tentBendS = -1; this.jointIdx = -1;
    this.tentRestTgt = 0;   // withdraw completely; the socket unlocks once stowed
    if (reroot) this.tentRerootPending = true;
    if (sulk > 0) this.sulkUntil = t + sulk;
  }

  private beginReach(t: number, cx: number, cy: number) {
    this.tentPhase = 'reach'; this.tentPhaseAt = t;
    this.tentStrainMax = Math.max(TENT_STRAIN_MIN, Math.min(TENT_STRAIN_MAX,
      TENT_STRAIN_MEAN + gauss1(this.rnd) * TENT_STRAIN_SD));
    // Measure from the actual socket, not the orb centre, and stop short by the
    // standoff — the same target settle's closed loop uses, so the reach hands
    // over to tracking without a jump.
    const rx = cx + Math.cos(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    const ry = cy + Math.sin(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    // Same aim point the tracking controller uses, so the reach hands over to
    // tracking without the two disagreeing about where the tip belongs.
    this.updateAimPoint(rx, ry);
    const span = Math.hypot(this.tentAimPt[0] - rx, this.tentAimPt[1] - ry) * 0.95;
    const cap = 0.95 * TENT_MAX_LEN / (1 + this.tentStrainMax);
    // Small floor, matching trackTarget. This was 0.22*TENT_MAX_LEN applied to
    // the UNSTRAINED length, which forced a ~0.50 material arm at the start of
    // every single reach no matter how close the cursor was — the same bug that
    // was fixed in trackTarget, still live on this path.
    this.tentRestTgt = Math.max(0.06, Math.min(cap, span / (1 + this.tentStrainMax)));
    // The material length this gesture is sized for — rule 2's single rescale,
    // fixed once at launch. Blended with the length the arm has right now so a
    // reach that starts from an already-extended arm is not re-timed as if it
    // were starting from a stub.
    this.tentReachL = Math.max(0.08,
      0.5 * (this.tentMatLen + this.tentRestTgt * (1 + this.tentStrainMax)));
    this.tentVScale = 0.7 + this.rnd() * 0.55;   // rule 2: amplitude rescale only
    // The give-up clock is deliberately NOT reset here. It used to be, on the
    // reasoning that a fresh attempt deserves a fresh chance — but 'settle'
    // re-commits to a reach whenever the tip is off station, so an arm that
    // could not reach you reset its own give-up clock roughly once a second and
    // both exits became unreachable. Measured on the live build: cursor held on
    // the far side of the body for 40 s, 40 entries into 'reach', zero searches,
    // zero re-roots, the socket stuck on the wrong side the whole time. It is
    // refreshed by engagement (settle) and by a fresh deployment out of 'rest'.
    this.tentBendS = 0; this.tentLead = 0; this.jointIdx = -1;
    // Resting curl (rad/world) of the not-yet-unrolled distal arm.
    const pa = this.rnd() * TAU, pb = this.rnd() * TAU;
    const sgn = this.rnd() < 0.5 ? -1 : 1;
    for (let i = 1; i < TENT_POINTS; i++) {
      this.tentCurl[i] = sgn * TENT_CURL_K
        * (0.6 * Math.sin(i * 0.31 + pa) + 0.4 * Math.sin(i * 0.77 + pb));
    }
    // Bend amplitude is the research's free "activation amplitude" parameter.
    const bx = cx + Math.cos(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    const by = cy + Math.sin(this.tentRootAngle) * this.orbRadius * TENT_ROOT_R;
    let err = Math.atan2(this.mouse[1] - by, this.mouse[0] - bx) - this.tentRootAngle;
    err = Math.atan2(Math.sin(err), Math.cos(err));
    this.tentBendAmp = (0.45 + 0.55 * Math.min(Math.abs(err) / 1.2, 1)) * (err >= 0 ? 1 : -1);
  }

  private beginSearch(t: number) {
    this.tentPhase = 'search'; this.tentPhaseAt = t;
    this.searchUntil = t + Math.max(4, Math.min(26,
      TENT_SEARCH_BOUT + gauss1(this.rnd) * TENT_SEARCH_BOUT_SD));
    this.searchRetargetAt = t;    // fire the first re-target immediately
    // Grope at whatever length it already has. Inflating to 0.55 L here meant
    // that whenever it dipped into search it shot out to 0.74 world against a
    // cursor barely 0.27 away, swept past it and read as erratic thrashing.
    this.tentRestTgt = this.tentRest;
    this.jointIdx = -1; this.tentBendS = -1;
  }

  /**
   * Rules 9/10: one continuous intensity scalar sets both retraction depth and
   * how far proximally it spreads. Returns whether the withdrawal actually
   * started — a damping-suppressed poke sets a refractory window rather
   * than being re-rolled on the very next tick.
   */
  private tryWithdraw(t: number, boost: number, invagTarget: number): boolean {
    if (t < this.pokeIgnoreUntil) return false;
    const raw = Math.max(0, Math.min(1,
      0.25 + 0.55 * Math.min(this.mouseSpeed / 1.6, 1) + 0.20 * boost));
    if (this.rnd() < 0.30 * this.tentHabit) {   // rule 10: frequency drops too
      this.pokeIgnoreUntil = t + 1.5;
      return false;
    }
    const I = this.gradeIntensity(raw);
    this.intensity = I;
    this.tentPhase = 'withdraw'; this.tentPhaseAt = t; this.jointGate = 0;
    const cs = this.contactS >= 0 ? this.tentArc[this.contactS] : this.tentMatLen * 0.7;
    // The joint forms 0.12-0.30 L proximal to the contact, scaling with intensity.
    const jointS = Math.max(0.05, cs - (0.12 + 0.18 * I) * TENT_MAX_LEN);
    this.jointIdx = this.arcToIndex(jointS);
    this.withdrawWaveS = jointS;
    const jx = this.tentRaw[this.jointIdx * 2], jy = this.tentRaw[this.jointIdx * 2 + 1];
    const px = this.tentRaw[(this.jointIdx - 1) * 2], py = this.tentRaw[(this.jointIdx - 1) * 2 + 1];
    const cross = (jx - px) * (this.mouse[1] - jy) - (jy - py) * (this.mouse[0] - jx);
    this.jointSign = cross > 0 ? -1 : 1;         // rotate AWAY from the cursor
    this.invagTarget = Math.max(0.04, Math.min(invagTarget, this.tentMatLen - 0.02));
    // Compressed from 0.9 + 1.3I + 2.5S: the owner wants it back on them in
    // about a second, not sulking for four.
    this.holdUntil = t + TENT_WITHDRAW_T + 0.35 + 0.5 * I + 1.2 * this.tentSensitised;
    this.alert = Math.min(1, this.alert + 0.35 + 0.35 * I);
    return true;
  }

  private beginInvaginate(t: number, I: number, target: number, reextendT: number) {
    this.tentPhase = 'invaginate'; this.tentPhaseAt = t;
    this.intensity = I;
    this.invagTarget = Math.max(0.04, Math.min(target, this.tentMatLen - 0.02));
    const rt = reextendT > 0 ? reextendT
      : TENT_INVAG_T * (TENT_REEXT_MIN + this.rnd() * (TENT_REEXT_MAX - TENT_REEXT_MIN));
    // A first-order lag reaches the 0.004 threshold in ~4.8τ, so τ = rt/5 makes
    // the re-extension actually take rt.
    this.reextTau = rt / 5.0;
    if (this.holdUntil < t) this.holdUntil = t + TENT_LATENCY + TENT_INVAG_T + 0.35 + 0.5 * I;
    this.jointIdx = -1; this.tentBendS = -1;
  }

  /**
   * Rule 10: scale a raw contact intensity by the repeat-damping factor and
   * advance the counter.
   *
   * This lives apart from tryWithdraw because the gentle, local-only path damps
   * too — per the spec the decrement is a local effect and does not need the
   * global response path. Routing only the strong path through it left repeated
   * light pokes producing an identical response forever.
   */
  private gradeIntensity(raw: number): number {
    if (raw > 0.75 && this.tentHabit > 0.6) {
      this.tentSensitised = 1;   // strong repeats invert to escalation
      return raw;
    }
    const I = raw * (1 - TENT_HABIT_DEPTH * this.tentHabit);
    this.tentHabit = Math.min(1, this.tentHabit + TENT_HABIT_STEP);
    return I;
  }

  /** Rule 9: gentle contact retracts only TO the contact point; hard contact recruits more. */
  private onContact(t: number, station: number) {
    this.contactS = station;
    const cs = this.tentArc[station];
    const raw = 0.25 + 0.55 * Math.min(this.mouseSpeed / 1.6, 1);
    if (raw < 0.55) {
      // Weak local touch: local response only. Depth scales with the graded
      // intensity, so a repeat-damped arm barely flinches instead of repeating
      // the identical retraction.
      const I = this.gradeIntensity(raw);
      this.intensity = I;
      // Retract TO the contact point at full intensity, and progressively less
      // as repeat damping sets in. This was inverted: scaling the target depth
      // by the intensity ratio made a damped arm retract *further*, so repeated
      // touches escalated instead of dying away.
      const ratio = Math.max(0, Math.min(1, I / Math.max(raw, 1e-4)));
      const full = Math.max(0.04, cs - 0.03);
      const depth = this.tentTipLen - (this.tentTipLen - full) * ratio;
      this.beginInvaginate(t, I, Math.max(0.04, depth), 0);
      // Repeated pokes at the same spot must not re-fire on every re-extension.
      this.pokeIgnoreUntil = t + 1.2;
    } else {
      this.tryWithdraw(t, 0.6, Math.max(0.04, cs * (1 - raw) + 0.04 * raw));
      this.pokeIgnoreUntil = t + 1.2;
    }
    this.contactS = -1;
  }

  // ---------------------------------------------------------- debug helpers
  // Reached through window.__nimOrbEngine.director, so they must be public.

  debugForceReach() {
    if (this.mode !== 'full') return;
    this.beginReach(this.time, this.centerX(), this.centerY());
  }

  debugForceSearch() { if (this.mode === 'full') this.beginSearch(this.time); }

  debugPoke(hard: boolean) {
    if (this.mode !== 'full') return;
    this.mouseSpeed = hard ? 3.0 : 0.2;
    this.pokeIgnoreUntil = -1;
    this.onContact(this.time, Math.max(2, Math.round(TENT_POINTS * 0.62)));
  }
}

/**
 * NimOrb v2 — GLSL sources.
 *
 * Data-access rules (the v1 tentacle bug class is eliminated by construction):
 * - Every float data texture is RGBA32F + NEAREST and read ONLY via texelFetch.
 * - The tentacle path is a plain uniform vec2 array — no texture sampling at all.
 * - All samplers are declared highp (ES 3.0 defaults samplers to lowp).
 *
 * Coordinate system ("world"): origin at orb-space center, y up, aspect-corrected
 * so circles are circles; 1 world unit = min(canvasW, canvasH) device px.
 * Clip conversion: clip = world * uWorldToClip, uWorldToClip = (2S/w, 2S/h).
 */

export const MAX_BLOBS = 8; // blob 0 = main, 1..7 = children (fixed hash bands)
export const TENT_POINTS = 32;

/** Shared GLSL: hashes, noise, curl, rotation, blob assignment. */
const COMMON = /* glsl */ `
const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float hash11(float n) { return fract(sin(n) * 43758.5453123); }

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n = i.x + i.y * 57.0 + i.z * 113.0;
  float a = hash11(n);
  float b = hash11(n + 1.0);
  float c = hash11(n + 57.0);
  float d = hash11(n + 58.0);
  float e = hash11(n + 113.0);
  float f1 = hash11(n + 114.0);
  float g = hash11(n + 170.0);
  float h = hash11(n + 171.0);
  return mix(
    mix(mix(a, b, f.x), mix(c, d, f.x), f.y),
    mix(mix(e, f1, f.x), mix(g, h, f.x), f.y),
    f.z
  );
}

float fbm(vec3 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    v += amp * noise3D(p);
    p *= 2.0;
    amp *= 0.5;
  }
  return v;
}

// Divergence-free 2D flow from the curl of a noise field.
vec2 curlNoise(vec2 p, float t) {
  float eps = 0.02;
  vec3 p3 = vec3(p * 3.0, t);
  float n1 = fbm(p3 + vec3(0.0, eps, 0.0));
  float n2 = fbm(p3 - vec3(0.0, eps, 0.0));
  float n3 = fbm(p3 + vec3(eps, 0.0, 0.0));
  float n4 = fbm(p3 - vec3(eps, 0.0, 0.0));
  return vec2((n1 - n2), -(n3 - n4)) / (2.0 * eps);
}

vec2 safeNormalize(vec2 v, vec2 fallback) {
  float len = length(v);
  return len > 1e-5 ? v / len : fallback;
}

// ---- Blob assignment -------------------------------------------------------
// Band 0 ([0,1/8) of hash space) belongs to main permanently, so the creature
// keeps a body even with every child spawned. Child b (1..7) owns band
// [b/8,(b+1)/8) and claims only the first uBlobWeight[b] fraction of it,
// ordered by a score that mixes the in-band hash coordinate (35%) with
// hemisphere alignment toward the child's spawn direction (65%) — a spawning
// child takes the facing hemisphere (contiguous bulge, not uniform dust).
// Weight changes move exactly one band edge: children only ever trade
// particles with main, never with each other.
int blobOf(float h1, vec2 home, vec2 spawnDirs[8], float weights[8]) {
  int band = clamp(int(floor(h1 * 8.0)), 0, 7);
  if (band == 0) return 0;
  float u = fract(h1 * 8.0);
  vec2 dir = spawnDirs[band];
  float align = 0.5 + 0.5 * dot(safeNormalize(home, vec2(1.0, 0.0)), dir);
  float score = u * 0.35 + (1.0 - align) * 0.65;
  return score < weights[band] ? band : 0;
}

// ---- Tentacle polyline -----------------------------------------------------
// 32 points resampled to uniform arclength on the CPU. Catmull-Rom between them.
vec2 catmullRom(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * ((2.0 * p1) + (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3);
}

vec2 samplePath(vec2 pts[${TENT_POINTS}], float pathLen, float s) {
  if (pathLen < 1e-4) return pts[0];
  float f = clamp(s / pathLen, 0.0, 1.0) * float(${TENT_POINTS - 1});
  int i = int(floor(f));
  float t = fract(f);
  int i0 = max(i - 1, 0);
  int i1 = i;
  int i2 = min(i + 1, ${TENT_POINTS - 1});
  int i3 = min(i + 2, ${TENT_POINTS - 1});
  return catmullRom(pts[i0], pts[i1], pts[i2], pts[i3], t);
}
`;

/** Fullscreen-triangle vertex shader (field + sim + bloom passes). */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
out vec2 vTexCoord;
void main() {
  float x = float((gl_VertexID & 1) << 2);
  float y = float((gl_VertexID & 2) << 1);
  vTexCoord = vec2(x, y) * 0.5;
  gl_Position = vec4(x - 1.0, y - 1.0, 0.0, 1.0);
}
`;

/** Home-space half-extent covered by the filament field texture. */
export const FIELD_EXTENT = 1.15;

/**
 * Filament field pass — the creature's anatomy.
 *
 * Domain-warped ridged noise produces an organic branching web (dense
 * irregular core, wispy dendritic tendrils) rather than evenly-spaced arms.
 * Rendered into a small RGBA16F texture every N frames and sampled by both
 * the sim and the render pass:
 *   rg = bounded ascent direction toward the nearest ridge (pulls particles
 *        onto filaments)
 *   b  = ridge strength 0..1 (drives radial reach, density and brightness)
 *   a  = per-region flow phase — smooth and low-frequency, so it is roughly
 *        constant along one strand but decorrelated between strands. The
 *        render pass uses it to de-phase the streaming pulses; without it the
 *        pulses line up into one expanding ring, which is exactly the kind of
 *        globally coherent optical flow that causes motion sickness.
 * The third noise dimension advances slowly, so the whole web reorganises
 * over ~a minute — it is never the same shape twice.
 */
export const FIELD_FS = /* glsl */ `#version 300 es
precision highp float;

uniform float uFieldTime;     // slow morph phase
uniform float uExtent;        // home-space half-extent
uniform float uBranch;        // domain-warp amount (branchiness)

in vec2 vTexCoord;
out vec4 fragColor;

float hash11(float n) { return fract(sin(n) * 43758.5453123); }

float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n = i.x + i.y * 57.0 + i.z * 113.0;
  float a = hash11(n);
  float b = hash11(n + 1.0);
  float c = hash11(n + 57.0);
  float d = hash11(n + 58.0);
  float e = hash11(n + 113.0);
  float f1 = hash11(n + 114.0);
  float g = hash11(n + 170.0);
  float h = hash11(n + 171.0);
  return mix(
    mix(mix(a, b, f.x), mix(c, d, f.x), f.y),
    mix(mix(e, f1, f.x), mix(g, h, f.x), f.y),
    f.z
  );
}

float fbm2(vec3 p) {
  return 0.6 * noise3D(p) + 0.3 * noise3D(p * 2.03) + 0.15 * noise3D(p * 4.01);
}

// Ridged, domain-warped noise: |1 - 2n| inverted gives thin crests that
// branch and merge like dendrites / river deltas.
float ridgeAt(vec2 p, float t) {
  vec2 w = vec2(fbm2(vec3(p * 1.4 + 11.3, t)), fbm2(vec3(p * 1.4 - 7.1, t)));
  vec2 q = p * 2.15 + (w - 0.5) * uBranch;
  float n = fbm2(vec3(q, t * 0.6));
  float r = 1.0 - abs(n * 2.0 - 1.0);
  return pow(clamp(r, 0.0, 1.0), 2.4);
}

void main() {
  vec2 p = (vTexCoord * 2.0 - 1.0) * uExtent;
  float t = uFieldTime;
  float e = 0.014;
  float c  = ridgeAt(p, t);
  float gx = ridgeAt(p + vec2(e, 0.0), t) - ridgeAt(p - vec2(e, 0.0), t);
  float gy = ridgeAt(p + vec2(0.0, e), t) - ridgeAt(p - vec2(0.0, e), t);
  vec2 grad = vec2(gx, gy) / (2.0 * e);
  float gl = length(grad);
  vec2 dir = gl > 1e-4 ? grad / gl : vec2(0.0);
  // Per-region flow phase (see header): low frequency in space so one strand
  // shares a phase, and slowly drifting in time so the streaming reorganises
  // along with the web.
  float flow = fbm2(vec3(p * 0.55 + 31.7, t * 0.35));
  // Bounded ascent step: direction × saturating magnitude.
  fragColor = vec4(dir * min(gl * 0.05, 1.0), c, flow);
}
`;

/**
 * Simulation pass: one texel = one particle (pos.xy, vel.zw), semi-implicit
 * Euler with dt-independent exponential damping. Never blends; never samples
 * with filtering.
 */
export const SIM_FS = /* glsl */ `#version 300 es
precision highp float;

uniform highp sampler2D uSim;   // pos.xy, vel.zw
uniform highp sampler2D uAttr;  // home.xy, hash1, hash2
uniform highp sampler2D uField; // filament field: rg = ascent dir, b = ridge

uniform float uDt;              // clamped fixed tick, seconds
uniform float uTimeWrap;        // wrapped sim time (mod 3600) for noise phases
uniform float uFieldExtent;     // home-space half-extent of the field texture
uniform float uFilament;        // strength of the pull onto filaments
uniform float uReach;           // how far ridge strength stretches home radius

// Blobs
uniform vec2 uBlobPos[${MAX_BLOBS}];
uniform vec4 uBlobData[${MAX_BLOBS}];   // radius, weight, twistPhase(wrapped), energy
uniform vec4 uBlobAux[${MAX_BLOBS}];    // spawnDir.xy, bridge(0..1), twistAmp(rad)
uniform float uTwistWave;               // radial bands of the torsion standing wave

// Global motion
uniform float uCurlStrength;
uniform float uSpringK;         // base stiffness (1/s^2)
uniform float uDamping;         // 1/s, applied as exp(-c*dt)
uniform float uMaxSpeed;        // world units/s
uniform vec3 uStretch;          // dir.xy, amount — squash & stretch of main home frame
uniform float uJitter;          // error-state random shove

// Mouse
uniform vec2 uMouseWorld;
uniform float uMouseRepulse;    // strength (already includes startle scaling)
uniform float uMouseRadius;     // gaussian radius, world units

// Tentacle (members latched via cone + hash threshold; stations are MATERIAL)
uniform float uTentFrac;        // latched hash2 threshold (0 = tentacle off)
uniform vec2 uTentConeDir;      // latched (slewed) cone direction in home space
uniform float uTentConeCos;     // cone half-angle cosine
uniform vec2 uTentPts[${TENT_POINTS}];
uniform float uTentPathLen;     // material arclength (uniform-arclength resampled)
uniform float uTentTipLen;      // spatial tip; pathLen - tipLen = fold-in depth
uniform float uTentMaxLen;      // station scale (max reach), never changes
uniform vec4 uTentBend;         // x=bendS(<0 disables) y=actLead z=quiver w=wavePhase
uniform vec4 uTentWave;         // x=amp y=k(rad/world) z=girthBase w=girthTip
uniform vec4 uTentSpring;       // x=kLimp y=kStiff z=dampLimp w=dampStiff
uniform vec4 uTentBlend;        // x=rootFade y=refluxRange (arclength, world)
uniform float uTentLimp;        // 0..1 distal sag

out vec4 fragColor;

${COMMON}

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4 st = texelFetch(uSim, coord, 0);
  vec4 attr = texelFetch(uAttr, coord, 0);
  vec2 home = attr.xy;
  float h1 = attr.z;
  float h2 = attr.w;

  int b = blobOf(h1, home, /* spawnDirs */ vec2[8](
    uBlobAux[0].xy, uBlobAux[1].xy, uBlobAux[2].xy, uBlobAux[3].xy,
    uBlobAux[4].xy, uBlobAux[5].xy, uBlobAux[6].xy, uBlobAux[7].xy
  ), float[8](
    uBlobData[0].y, uBlobData[1].y, uBlobData[2].y, uBlobData[3].y,
    uBlobData[4].y, uBlobData[5].y, uBlobData[6].y, uBlobData[7].y
  ));

  vec2 blobPos = uBlobPos[b];
  float radius = uBlobData[b].x;
  float twistPhase = uBlobData[b].z;
  float energy = uBlobData[b].w;

  vec2 pos = st.xy;
  vec2 vel = st.zw;

  // ---- NaN/Inf self-heal (persistent state must never keep poison) ----
  vec2 healPos = blobPos + home * radius;
  bool bad = isnan(pos.x) || isnan(pos.y) || isinf(pos.x) || isinf(pos.y)
          || isnan(vel.x) || isnan(vel.y) || isinf(vel.x) || isinf(vel.y);
  if (bad) {
    fragColor = vec4(healPos, 0.0, 0.0);
    return;
  }

  float dt = clamp(uDt, 0.001, 0.034);

  // ---- Target: filament web in a slowly rotating home frame ----
  // Particles are pulled onto the ridges of the filament field and stretched
  // outward along strong ridges, so the body reads as a dendritic web with a
  // dense core — not a geometric rosette.
  vec2 warpedHome = home;
  float ridge = 0.0;
  {
    vec2 uv = home / (2.0 * uFieldExtent) + 0.5;
    vec3 fld = texture(uField, uv).rgb;
    ridge = fld.z;
    float filStrength = (b == 0 ? 1.0 : 0.45) * uFilament;
    float edge = smoothstep(0.04, 0.45, length(home));
    warpedHome += fld.xy * filStrength * edge;
    // Off-ridge particles fall back toward the dense core; on-ridge particles
    // reach outward into tendrils.
    float dens = mix(0.55, 1.0, smoothstep(0.08, 0.62, ridge));
    float reach = (b == 0 ? 1.0 : 0.5) * uReach;
    warpedHome *= dens + ridge * reach * edge;
  }

  float homeR = length(warpedHome);
  float homeA = atan(warpedHome.y, warpedHome.x);

  // Torsion, not rotation. A structured, high-contrast field turning
  // coherently is the classic vection trigger — it made the orb genuinely
  // nauseating to watch. So the body now twists back and forth in radial
  // bands instead of turning as one piece: the angle offset reverses sign
  // both along the radius (uTwistWave) and in time (twistPhase is an
  // oscillator phase, not an accumulating angle), so there is no net angular
  // drift for the eye to lock onto and nothing winds up over time.
  float twist = sin(twistPhase + homeR * uTwistWave) * uBlobAux[b].w;
  vec2 rotHome = vec2(cos(homeA + twist), sin(homeA + twist)) * homeR;

  // Squash & stretch of the main body along its velocity.
  if (b == 0 && uStretch.z > 0.001) {
    vec2 sdir = uStretch.xy;
    vec2 perp = vec2(-sdir.y, sdir.x);
    float along = dot(rotHome, sdir);
    float across = dot(rotHome, perp);
    rotHome = sdir * along * (1.0 + uStretch.z) + perp * across * (1.0 - uStretch.z * 0.6);
  }

  vec2 target = blobPos + rotHome * radius;

  // ---- Forces ----
  // Spring (per-particle stiffness jitter so the body wobbles, not translates).
  float k = uSpringK * (0.8 + 0.4 * h2);
  vec2 force = (target - pos) * k;

  // Curl flow — the "alive" swirl. Phase offset per particle breaks lockstep.
  force += curlNoise(pos * 2.2 + h1 * 3.7, uTimeWrap * 0.25 + h1 * 0.5) * uCurlStrength * (0.6 + 0.8 * energy);

  // Mouse repulsion (gaussian).
  vec2 fromMouse = pos - uMouseWorld;
  float md = length(fromMouse);
  if (uMouseRepulse > 0.0001 && md < uMouseRadius * 3.0) {
    float g = exp(-(md * md) / max(uMouseRadius * uMouseRadius, 1e-6));
    force += safeNormalize(fromMouse, vec2(0.0, 1.0)) * g * uMouseRepulse;
  }

  // Umbilical bridge: in-transit particles of spawning/merging children are
  // weakly attracted to the main<->child segment → a filament that necks.
  float bridge = uBlobAux[b].z;
  if (b > 0 && bridge > 0.001) {
    float distToTarget = distance(pos, target);
    if (distToTarget > radius * 1.2) {
      vec2 a = uBlobPos[0];
      vec2 c = blobPos;
      vec2 ab = c - a;
      float lenSq = max(dot(ab, ab), 1e-6);
      float t = clamp(dot(pos - a, ab) / lenSq, 0.0, 1.0);
      vec2 seg = a + ab * t;
      force += (seg - pos) * uSpringK * 0.35 * bridge;
    }
  }

  // Error-state jitter.
  if (uJitter > 0.001) {
    float ja = hash11(h1 * 913.7 + floor(uTimeWrap * 30.0)) * TAU;
    force += vec2(cos(ja), sin(ja)) * uJitter;
  }

  // ---- Tentacle override (force-based; never teleports) ----
  if (uTentFrac > 0.0 && b == 0) {
    bool member = h2 < uTentFrac
      && dot(safeNormalize(home, vec2(1.0, 0.0)), uTentConeDir) > uTentConeCos;
    if (member) {
      // MATERIAL station, fixed per particle across the whole max length.
      float m = pow(fract(h1 * 7919.0), 1.15) * uTentMaxLen;

      // How committed this particle is to the limb, 0..1. One factor fixes two
      // separate artefacts:
      //   - it ramps IN across uTentBlend.x of arclength, so the root dissolves
      //     into the body instead of beginning on a hard cut line;
      //   - it ramps OUT past the arm's current end, so material shed by a
      //     retraction slides back down the shaft and diffuses home from the
      //     base, rather than being dropped from the tip and flying straight to
      //     the core.
      float rootFade = max(uTentBlend.x, 1e-4);
      float reflux   = max(uTentBlend.y, 1e-4);
      float excess   = max(m - uTentPathLen, 0.0);
      float commit   = smoothstep(0.0, rootFade, m)
                     * (1.0 - smoothstep(0.0, reflux, excess));
      if (commit > 0.002) {
        // Released material FLOWS DOWN THE SHAFT to the root rather than being
        // parked at the end: as its excess grows it slides from the tip back to
        // s = 0, which is inside the body, and only lets go once it gets there.
        // Holding it at the end instead meant it was released out in open space
        // and sprayed straight to the core.
        float back = clamp(excess / reflux, 0.0, 1.0);
        float s = min(m, uTentPathLen) * (1.0 - back);
        // Rule 8: fold in, do not scale. Material beyond the spatial tip has
        // been drawn back INSIDE the tube. It maps linearly across the remaining
        // tube rather than clamping to s=0, which is both what the fold-in
        // physically does and stops a deep retraction piling ~90% of the arm's
        // particles into one bright knot at the root.
        float inside = 0.0;
        if (s > uTentTipLen) {
          float f = clamp((s - uTentTipLen) / max(uTentPathLen - uTentTipLen, 1e-4), 0.0, 1.0);
          s = uTentTipLen * (1.0 - f);
          inside = 1.0;
        }

        vec2 p  = samplePath(uTentPts, uTentPathLen, s);
        vec2 p2 = samplePath(uTentPts, uTentPathLen, min(s + 0.02, uTentPathLen));
        vec2 dir  = safeNormalize(p2 - p, vec2(1.0, 0.0));
        vec2 perp = vec2(-dir.y, dir.x);

        // Taper is a property of the MATERIAL, so the folded column keeps its
        // own thin tip girth.
        float sn = clamp(m / max(uTentPathLen, 1e-4), 0.0, 1.0);

        // Rule 12: one coherent travelling wave, lambda = 0.7 L, amplitude
        // growing exponentially toward the tip. h1 is scaled by 0.6 rad rather
        // than TAU — a full period per particle destroys the wave into fuzz.
        // uTentBend.w is integrated and pre-wrapped, so changing the wave rate
        // between behaviours cannot pop it the way uTimeWrap * rate would.
        // exp(1.6) put a 5x amplitude swell on the last stations, which is what
        // made the tip fizz rather than point. Rule 12 wants growth toward the
        // tip, not a firework.
        float amp  = uTentWave.x * exp(0.9 * sn);
        float wave = sin(s * uTentWave.y - uTentBend.w + h1 * 0.6) * amp;

        // Shaft girth, tapering base -> tip; the invaginated column is drawn
        // thin so it reads as being inside the tube. The root flares hard so the
        // join reads as the body thickening into a limb rather than a tube
        // starting abruptly at the surface.
        float flare = 1.0 + 3.2 * (1.0 - smoothstep(0.0, rootFade * 2.2, m));
        float girth = mix(uTentWave.z, uTentWave.w, sn) * flare * mix(1.0, 0.35, inside);
        float scat  = (fract(h2 * 631.0) - 0.5) * girth;

        // Limp distal sag + quiver (rule 11), both distal-weighted.
        float sag = uTentLimp * 0.020 * sn * sn
                  * sin(uTimeWrap * 1.0 + h2 * TAU + s * 3.0);
        float qv  = uTentBend.z * 0.010
                  * (hash11(h2 * 311.0 + floor(uTimeWrap * 22.0)) - 0.5)
                  * smoothstep(0.55, 1.0, sn);

        vec2 tpos = p + perp * (wave + scat + sag + qv);

        // Curious tip micro-orbit, suppressed while invaginated. Every particle
        // orbited on its own phase at 3 rad/s, which read as a spray of sparks
        // rather than a tip — halved and slowed so it is a shimmer.
        float tipDist = uTentTipLen - s;
        if (tipDist < 0.045 && inside < 0.5) {
          float oa = uTimeWrap * 1.0 + h2 * TAU;
          tpos += vec2(cos(oa), sin(oa)) * 0.004 * (1.0 - tipDist / 0.045);
        }

        // Rule 4: activation leads the bend. Proximal to the front the particle
        // is stiffly bound to the centreline; distal to it it is limp, so it
        // lags, overshoots the stop and whips.
        float act = 1.0;
        if (uTentBend.x >= 0.0) {
          float front = uTentBend.x + uTentBend.y;
          act = 1.0 - smoothstep(front - 0.10, front + 0.10, s);
        }
        // Blend against the forces already accumulated (body spring, curl,
        // mouse) rather than overriding them. At the root and on the way out
        // commit is partial, so the particle is genuinely shared between limb
        // and body — that gradient IS the soft join, and it is what lets a
        // released particle drift home instead of snapping.
        vec2 armForce = (tpos - pos) * uSpringK * mix(uTentSpring.x, uTentSpring.y, act);
        force = mix(force, armForce, commit);
        vel  *= exp(-mix(uTentSpring.z, uTentSpring.w, act) * commit * dt);
      }
    }
  }

  // ---- Integrate (semi-implicit Euler, dt-independent damping) ----
  vel += force * dt;
  vel *= exp(-uDamping * dt);
  float speed = length(vel);
  if (speed > uMaxSpeed) vel *= uMaxSpeed / speed;
  pos += vel * dt;

  fragColor = vec4(pos, vel);
}
`;

/**
 * Render vertex shader: texelFetch position + attributes, compute per-blob
 * color with transit blending, palette wipe, sparkle/flicker, tentacle glow.
 */
export const RENDER_VS = /* glsl */ `#version 300 es
precision highp float;

uniform highp sampler2D uSim;
uniform highp sampler2D uAttr;
uniform highp sampler2D uField;
uniform float uFieldExtent;

uniform vec2 uWorldToClip;      // (2S/w, 2S/h)
uniform float uPointSize;       // base size in device px
uniform float uMaxPointSize;    // driver ALIASED_POINT_SIZE_RANGE max
uniform float uTimeWrap;
uniform float uFrame;           // integer frame counter for per-frame hashes
uniform float uBrightness;      // global (state × blink × drowse × stale)
uniform float uAlert;           // post-startle boost 0..1
uniform float uPulsePhase;      // wrapped; advances outward along the strands
uniform float uPulseWave;       // spatial frequency of the streaming pulses
uniform float uPulseAmt;        // 0..1 depth of the streaming modulation

// Blobs (same layout as sim)
uniform vec2 uBlobPos[${MAX_BLOBS}];
uniform vec4 uBlobData[${MAX_BLOBS}];
uniform vec4 uBlobAux[${MAX_BLOBS}];
uniform vec3 uBlobEdge[${MAX_BLOBS}];
uniform vec3 uBlobCore[${MAX_BLOBS}];

// Main-palette wipe (noise-front, core -> edge)
uniform vec3 uPrevEdge;
uniform vec3 uPrevCore;
uniform float uWipeFront;       // 0..1, 1 = done (uBlobEdge/Core[0] fully shown)
uniform float uSparkle;         // thinking sparkle 0..1
uniform float uFlicker;         // error flicker 0..1

// Tentacle (must match sim's membership and station computation exactly, or
// the glow lands on different particles than the motion)
uniform float uTentFrac;
uniform vec2 uTentConeDir;
uniform float uTentConeCos;
uniform float uTentPathLen;
uniform float uTentTipLen;
uniform float uTentMaxLen;
uniform vec4 uTentBend;         // x=bendS y=lead z=quiver w=wavePhase
uniform vec4 uTentBlend;        // x=rootFade y=refluxRange

out vec4 vColor;
out float vGlow;

${COMMON}

void main() {
  int texW = textureSize(uSim, 0).x;
  ivec2 coord = ivec2(gl_VertexID % texW, gl_VertexID / texW);
  vec4 st = texelFetch(uSim, coord, 0);
  vec4 attr = texelFetch(uAttr, coord, 0);
  vec2 pos = st.xy;
  vec2 home = attr.xy;
  float h1 = attr.z;
  float h2 = attr.w;

  int b = blobOf(h1, home, vec2[8](
    uBlobAux[0].xy, uBlobAux[1].xy, uBlobAux[2].xy, uBlobAux[3].xy,
    uBlobAux[4].xy, uBlobAux[5].xy, uBlobAux[6].xy, uBlobAux[7].xy
  ), float[8](
    uBlobData[0].y, uBlobData[1].y, uBlobData[2].y, uBlobData[3].y,
    uBlobData[4].y, uBlobData[5].y, uBlobData[6].y, uBlobData[7].y
  ));

  float homeR = length(home);
  float energy = uBlobData[b].w;

  // Filament membership: on-ridge particles are the bright wiry web, off-ridge
  // ones are the faint haze between strands.
  vec4 fld = texture(uField, home / (2.0 * uFieldExtent) + 0.5);
  float ridge = fld.z;
  float onFil = smoothstep(0.10, 0.55, ridge);

  // Energy streaming outward along the strands — the Person-of-Interest tell.
  // This is brightness travelling, not particles: the structure itself stays
  // put, so it reads as light running through the web without producing any
  // bulk optical flow. Each region carries its own phase offset from the
  // field's flow channel, so the pulses never assemble into one coherent
  // expanding ring.
  float stream = 1.0 + onFil * uPulseAmt
    * sin(homeR * uPulseWave - uPulsePhase + fld.w * TAU);

  // ---- Main palette with noise-front wipe (mood ripple, not a crossfade) ----
  float wipeCoord = homeR * 0.7 + fract(h1 * 271.1) * 0.3;
  float reveal = 1.0 - smoothstep(uWipeFront - 0.15, uWipeFront + 0.05, wipeCoord);
  vec3 mainEdge = mix(uPrevEdge, uBlobEdge[0], reveal);
  vec3 mainCore = mix(uPrevCore, uBlobCore[0], reveal);
  float frontBump = exp(-abs(wipeCoord - uWipeFront) * 8.0) * step(0.001, uWipeFront) * step(uWipeFront, 0.999) * 0.2;

  // Core/edge mix within a blob by home radius.
  float coreMix = 1.0 - smoothstep(0.0, 0.55, homeR);
  vec3 mainColor = mix(mainEdge, mainCore, coreMix);
  vec3 blobColor = mix(uBlobEdge[b], uBlobCore[b], coreMix);

  // ---- Transit blend: color follows the journey, not the bucket ----
  vec3 color;
  if (b == 0) {
    color = mainColor;
  } else {
    float span = max(distance(uBlobPos[b], uBlobPos[0]), 0.05);
    float p = clamp(distance(pos, uBlobPos[0]) / span, 0.0, 1.0);
    color = mix(mainColor, blobColor, smoothstep(0.15, 0.85, p));
    // White-hot mid-transit — bloom turns the stream into visible energy.
    color = mix(color, vec3(1.0, 0.98, 0.92), p * (1.0 - p) * 1.4);
  }

  // Sparkle (thinking) off an integer frame counter (stable vs uTime drift).
  if (uSparkle > 0.3 && hash11(h1 * 523.0 + floor(uFrame / 7.0)) > 0.96) {
    color = mix(color, vec3(1.0, 0.95, 0.8), uSparkle);
  }
  // Error flicker.
  if (uFlicker > 0.05) {
    color = mix(color, vec3(1.0, 0.45, 0.15), hash11(h1 * 77.7 + floor(uFrame / 4.0)) * 0.5 * uFlicker);
  }

  color += frontBump;

  // ---- Tentacle glow (same membership + station math as the sim) ----
  float glow = 0.0;
  if (uTentFrac > 0.0 && b == 0) {
    bool member = h2 < uTentFrac
      && dot(safeNormalize(home, vec2(1.0, 0.0)), uTentConeDir) > uTentConeCos;
    if (member) {
      float m = pow(fract(h1 * 7919.0), 1.15) * uTentMaxLen;
      // Must mirror SIM_FS exactly or the glow lands on different particles
      // than the motion.
      float rootFade = max(uTentBlend.x, 1e-4);
      float reflux   = max(uTentBlend.y, 1e-4);
      float excess   = max(m - uTentPathLen, 0.0);
      float commit   = smoothstep(0.0, rootFade, m)
                     * (1.0 - smoothstep(0.0, reflux, excess));
      if (commit > 0.002) {
        float back = clamp(excess / reflux, 0.0, 1.0);
        float s = min(m, uTentPathLen) * (1.0 - back);
        float inside = 0.0;
        if (s > uTentTipLen) {
          float f = clamp((s - uTentTipLen) / max(uTentPathLen - uTentTipLen, 1e-4), 0.0, 1.0);
          s = uTentTipLen * (1.0 - f);
          inside = 1.0;
        }
        float sn = clamp(m / max(uTentPathLen, 1e-4), 0.0, 1.0);

        glow = sn * 0.5;

        // Light streams along the strand, on a wavenumber deliberately unlike
        // the mechanical one so shape and light do not lock together.
        glow += (0.5 + 0.5 * sin(s * 9.0 - uTentBend.w)) * 0.35 * sn;

        // Energy gathers AT the travelling bend — the clearest single signature
        // that a reach is a propagating wave rather than the arm sliding out.
        if (uTentBend.x >= 0.0) {
          float bd = (s - uTentBend.x) / (0.14 * uTentMaxLen);
          glow += exp(-0.5 * bd * bd) * 1.0;
        }

        float tipDist = uTentTipLen - s;
        if (tipDist < 0.045 && inside < 0.5) glow += (1.0 - tipDist / 0.045) * 1.6;

        // The invaginated column is dim and cool — it is inside the tube.
        glow *= mix(1.0, 0.22, inside);
        color = mix(color, vec3(0.55, 0.80, 1.0), inside * 0.5);
        glow *= (1.0 + uTentBend.z * 0.35);
        // Fade the limb's own light in with its commitment, so the root reads
        // as body brightening into limb and released material dims as it lets go.
        glow *= commit;
      }
    }
  }

  // ---- Brightness ----
  // High dynamic range across the body: a hot dense core, bright strands, and
  // a faint haze between them. This contrast is what makes the web read as a
  // living structure instead of a uniform ball of dust.
  float coreGlow = 1.0 + pow(max(1.0 - homeR, 0.0), 2.0) * 2.6;
  float filGlow = mix(0.35, 1.15, onFil);
  // Sparse "nodes" along the strands — bright points where filaments cross.
  float nodeHash = hash11(h1 * 3571.0);
  float node = step(0.994, nodeHash) * onFil * 2.2;
  float brightness = uBrightness * coreGlow * filGlow * stream * (0.85 + 0.5 * energy)
                   * (1.0 + uAlert * 0.2) + glow * 0.5 + node;

  // ---- Position & size ----
  gl_Position = vec4(pos * uWorldToClip, 0.0, 1.0);

  float shimmer = 0.8 + 0.2 * sin(uTimeWrap * 4.0 + h1 * 47.0);
  float sizeCore = 1.0 + (1.0 - homeR) * 0.35;
  gl_PointSize = clamp(
    uPointSize * shimmer * sizeCore * (1.0 + glow * 0.4) * (1.0 + node * 0.35),
    1.0, uMaxPointSize);

  // Off-filament particles are faint haze; on-filament ones carry the form.
  float alpha = mix(0.22, 0.82, onFil);
  vColor = vec4(color * brightness, alpha);
  vGlow = glow;
}
`;

/** Render fragment shader — soft round sprite, premultiplied alpha. */
export const RENDER_FS = /* glsl */ `#version 300 es
precision highp float;

in vec4 vColor;
in float vGlow;
out vec4 fragColor;

void main() {
  vec2 coord = gl_PointCoord * 2.0 - 1.0;
  float dist = length(coord);
  float alpha = 1.0 - smoothstep(0.0, 1.0, dist);
  alpha = alpha * alpha * alpha;
  float glow = exp(-dist * 1.8);
  vec3 color = vColor.rgb * (1.0 + glow * 0.8 + exp(-dist * 1.2) * vGlow * 0.5);
  float a = vColor.a * alpha;
  fragColor = vec4(color * a, a);
}
`;

/** Bloom passes (proven v1 chain, unchanged semantics — RGBA16F only). */
export const BLOOM_BRIGHT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uTexture;
uniform float uThreshold;
in vec2 vTexCoord;
out vec4 fragColor;
void main() {
  vec4 color = texture(uTexture, vTexCoord);
  float luminance = dot(color.rgb, vec3(0.299, 0.587, 0.114));
  float brightness = max(0.0, luminance - uThreshold);
  brightness = brightness / (brightness + 1.0);
  fragColor = vec4(color.rgb * brightness, 1.0);
}
`;

export const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uTexture;
uniform vec2 uDirection;
uniform vec2 uResolution;
/**
 * Blur reach relative to the full-page look. The kernel is otherwise a fixed
 * ±16 device px, which is ~5% of the full page's orb radius but ~26% of the
 * 180 px sidebar's — a halo five times too wide for the creature, which
 * smeared away exactly the filament structure the avatar was missing.
 */
uniform float uBlurScale;
in vec2 vTexCoord;
out vec4 fragColor;
void main() {
  vec2 texelSize = 1.0 / uResolution;
  float weights[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  vec4 result = texture(uTexture, vTexCoord) * weights[0];
  for (int i = 1; i < 5; i++) {
    vec2 offset = uDirection * texelSize * float(i) * 2.0 * uBlurScale;
    result += texture(uTexture, vTexCoord + offset) * weights[i];
    result += texture(uTexture, vTexCoord - offset) * weights[i];
  }
  fragColor = result;
}
`;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uScene;
uniform highp sampler2D uBloom;
uniform float uBloomIntensity;
in vec2 vTexCoord;
out vec4 fragColor;
void main() {
  vec4 scene = texture(uScene, vTexCoord);
  vec4 bloom = texture(uBloom, vTexCoord);
  vec3 result = scene.rgb + bloom.rgb * uBloomIntensity;
  result = result / (result + 1.0);
  fragColor = vec4(result, scene.a);
}
`;

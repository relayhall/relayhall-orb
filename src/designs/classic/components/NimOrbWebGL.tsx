/**
 * NimOrb WebGL - Fluid Neural Cloud
 * 
 * A glowing particle cloud that represents Nim's consciousness:
 * - Curl noise for fluid-like swirling motion
 * - Bloom post-processing for radiant glow
 * - Brightness = activity (dim idle → radiant thinking)
 * - Neurons that shine when thinking!
 */

import { useRef, useEffect, useCallback, useMemo, memo } from 'react';
import './NimOrbWebGL.css';

// ============================================
// TYPES
// ============================================

type OrbState = 'idle' | 'thinking' | 'tool-use' | 'typing' | 'waiting' | 'error';

interface SubAgent {
  id: string;
  label: string;
  angle: number;
  distance: number;
  progress: number;
  spawning: boolean;
}

interface NimOrbWebGLProps {
  state?: OrbState;
  subAgents?: SubAgent[];
  onOrbClick?: () => void;
  onFpsUpdate?: (fps: number) => void;
  particleCount?: number;
  size?: number;  // Legacy: if provided, uses square canvas
  width?: number;  // New: explicit width (takes precedence over size)
  height?: number; // New: explicit height (takes precedence over size)
  showFps?: boolean;
  enableTentacles?: boolean;  // Enable mouse-following tentacle (default: true)
}

// ============================================
// SHADERS
// ============================================

// Particle vertex shader with curl noise for fluid motion
// Now with smooth state transitions and mouse interaction!
const PARTICLE_VS = `#version 300 es
precision highp float;

uniform sampler2D uBasePositions;
uniform float uTime;
uniform float uState;
uniform float uPrevState;           // Previous state for transitions
uniform float uTransitionProgress;  // 0 = prev state, 1 = current state
uniform float uTransitionTime;      // Time when transition started (for rotation phase continuity)
uniform vec2 uResolution;
uniform float uPointSize;
uniform float uBrightness;  // State-based overall brightness

// Mouse interaction uniforms
uniform vec2 uMousePos;         // Mouse position in normalized coords (0-1)
uniform float uMouseActive;     // 1.0 if mouse is near orb, 0.0 otherwise
uniform float uMouseDist;       // Distance from mouse to orb center
uniform float uMouseInfluence;  // Smoothed influence (for transitions)
uniform float uAspectRatio;     // width / height - for non-square canvases

// Path-following tentacle uniforms
uniform sampler2D uPathTexture;   // 64x1 texture with path positions
uniform float uPathLength;        // Number of valid points in path (0-64)
uniform float uTentacleExtension; // 0 = retracted, 1 = fully extended

out vec4 vColor;
out float vBrightness;
out float vMouseGlow;  // Extra glow for mouse-affected particles

// ========================================
// NOISE FUNCTIONS
// ========================================

float hash(float n) {
  return fract(sin(n) * 43758.5453123);
}

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

// 3D noise for curl noise
float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  
  float n = i.x + i.y * 57.0 + i.z * 113.0;
  
  float a = hash(n);
  float b = hash(n + 1.0);
  float c = hash(n + 57.0);
  float d = hash(n + 58.0);
  float e = hash(n + 113.0);
  float f1 = hash(n + 114.0);
  float g = hash(n + 170.0);
  float h = hash(n + 171.0);
  
  return mix(
    mix(mix(a, b, f.x), mix(c, d, f.x), f.y),
    mix(mix(e, f1, f.x), mix(g, h, f.x), f.y),
    f.z
  );
}

// Fractal brownian motion
float fbm(vec3 p) {
  float value = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 4; i++) {
    value += amplitude * noise3D(p);
    p *= 2.0;
    amplitude *= 0.5;
  }
  return value;
}

// ========================================
// CURL NOISE - The magic for fluid motion!
// ========================================
// Curl of a 3D noise field gives divergence-free flow (like incompressible fluid)
vec2 curlNoise(vec2 p, float t) {
  float eps = 0.01;
  
  // Sample noise field at slightly offset positions
  vec3 p3 = vec3(p * 3.0, t * 0.3);
  
  float n1 = fbm(p3 + vec3(0.0, eps, 0.0));
  float n2 = fbm(p3 - vec3(0.0, eps, 0.0));
  float n3 = fbm(p3 + vec3(eps, 0.0, 0.0));
  float n4 = fbm(p3 - vec3(eps, 0.0, 0.0));
  
  // Curl = (dz/dy - dy/dz, dx/dz - dz/dx)
  // In 2D, we use: (dn/dy, -dn/dx)
  float curlX = (n1 - n2) / (2.0 * eps);
  float curlY = -(n3 - n4) / (2.0 * eps);
  
  return vec2(curlX, curlY);
}

// ========================================
// STATE PARAMETER HELPERS
// ========================================
// Returns: vec4(curlStrength, curlSpeed, rotationSpeed, breatheSpeed)
// NOTE: curlSpeed and rotationSpeed must be CONSTANT across all states!
// Varying time-multiplied values causes discontinuities during transitions.
// State differences come from curlStrength and breatheSpeed only.
vec4 getStateMotionParams(float state) {
  // IDLE: Calm, subtle curl
  if (state < 0.5) {
    return vec4(0.025, 0.6, 0.3, 1.2);  // curlSpeed=0.6 (constant), lower curlStrength
  }
  // THINKING: Active
  else if (state < 1.5) {
    return vec4(0.05, 0.6, 0.3, 2.0);   // curlSpeed=0.6 (constant)
  }
  // WORKING: Same as thinking
  else if (state < 2.5) {
    return vec4(0.05, 0.6, 0.3, 2.0);   // curlSpeed=0.6 (constant)
  }
  // TYPING: Same as thinking
  else if (state < 3.5) {
    return vec4(0.05, 0.6, 0.3, 2.0);   // curlSpeed=0.6 (constant)
  }
  // WAITING: Subtle
  else if (state < 4.5) {
    return vec4(0.03, 0.6, 0.3, 1.6);   // curlSpeed=0.6 (constant)
  }
  // ERROR: Active
  else {
    return vec4(0.06, 0.6, 0.3, 2.5);   // curlSpeed=0.6 (constant)
  }
}

// Returns arm configuration: vec2(armCount, armAttraction)
// armAttraction controls how strongly particles are pulled toward arms
// Keep values LOW (0.01-0.03) for gentle, slow drifting
vec2 getStateArmConfig(float state) {
  // IDLE: 4 soft arms, very gentle
  if (state < 0.5) {
    return vec2(4.0, 0.015);
  }
  // THINKING: 5 arms
  else if (state < 1.5) {
    return vec2(5.0, 0.02);
  }
  // WORKING: 6 arms
  else if (state < 2.5) {
    return vec2(6.0, 0.018);
  }
  // TYPING: 4 arms
  else if (state < 3.5) {
    return vec2(4.0, 0.018);
  }
  // WAITING: 3 arms, very subtle
  else if (state < 4.5) {
    return vec2(3.0, 0.012);
  }
  // ERROR: 8 arms, slightly more active
  else {
    return vec2(8.0, 0.025);
  }
}

// Find nearest arm angle and attraction strength
float getNearestArmAngle(float currentAngle, float armCount, float baseRotation) {
  float armSpacing = 6.28318530718 / armCount;  // 2*PI / armCount
  // Arms rotate with base rotation
  float rotatedAngle = currentAngle - baseRotation;
  // Find nearest arm
  float nearestArm = round(rotatedAngle / armSpacing) * armSpacing;
  // Add back the rotation
  return nearestArm + baseRotation;
}

// Returns glow intensity (base value, without pulsing)
float getStateGlow(float state) {
  return 1.4; // All states have same base glow
}

// ========================================
// MOUSE INTERACTION FUNCTIONS - PATH-FOLLOWING TENTACLE
// ========================================
// The tentacle grows along the path the mouse took, creating a snake-like trail.
// When retracting, it follows the same path back to the orb.

// Catmull-Rom spline interpolation for smooth path following
vec2 catmullRom(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  
  vec2 a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3;
  vec2 b = p0 - 2.5 * p1 + 2.0 * p2 - 0.5 * p3;
  vec2 c = -0.5 * p0 + 0.5 * p2;
  vec2 d = p1;
  
  return a * t3 + b * t2 + c * t + d;
}

// Helper to adjust a position from canvas space to aspect-corrected particle space
// IMPORTANT: Particles are rendered with aspect correction in clip space:
//   - Wide canvas: clipPos.x /= uAspectRatio (X compressed)
//   - Tall canvas: clipPos.y *= uAspectRatio (Y compressed)
// To convert mouse canvas coords TO particle space, we need the INVERSE:
//   - Wide canvas: particleX = centerX + (canvasX - centerX) * aspectRatio
//   - Tall canvas: particleY = centerY + (canvasY - centerY) / aspectRatio
vec2 adjustForAspectRatio(vec2 pos, vec2 center) {
  // Convert canvas-normalized coords to particle clip space
  // Particles have their X divided by aspectRatio at render time,
  // so we need to PRE-multiply X to compensate
  vec2 adjusted = pos;
  if (uAspectRatio > 1.0) {
    // Wide canvas: X will be compressed, so expand X to compensate
    adjusted.x = center.x + (pos.x - center.x) * uAspectRatio;
  } else if (uAspectRatio < 1.0) {
    // Tall canvas: Y will be compressed, so expand Y to compensate
    adjusted.y = center.y + (pos.y - center.y) / uAspectRatio;
  }
  return adjusted;
}

// Sample a position along the path (t: 0=orb center, 1=tip at most recent mouse pos)
vec2 samplePath(float t, vec2 orbCenter) {
  // If no path data or extension is 0, return orb center
  if (uPathLength < 2.0 || uTentacleExtension < 0.01) {
    return orbCenter;
  }
  
  // t=0 is orb center, t=1 is the tip (most recent point in path)
  // Map t to path index: 0 → oldest point, 1 → newest point
  float pathT = t * min(uPathLength - 1.0, 63.0);
  
  // Get the four points for Catmull-Rom interpolation
  int idx = int(floor(pathT));
  float frac = fract(pathT);
  
  // Clamp indices
  int idx0 = max(idx - 1, 0);
  int idx1 = idx;
  int idx2 = min(idx + 1, int(uPathLength) - 1);
  int idx3 = min(idx + 2, int(uPathLength) - 1);
  
  // Sample from path texture (64x1 texture, RG channels = x,y)
  // Path is in screen coords. We need:
  // - X: Expand by aspectRatio (compensate for final clipPos.x /= aspectRatio)
  // - Y: Flip (JS Y=1 is top, but after clip conversion Y=1 renders at top)
  vec2 raw0 = texture(uPathTexture, vec2((float(idx0) + 0.5) / 64.0, 0.5)).xy;
  vec2 raw1 = texture(uPathTexture, vec2((float(idx1) + 0.5) / 64.0, 0.5)).xy;
  vec2 raw2 = texture(uPathTexture, vec2((float(idx2) + 0.5) / 64.0, 0.5)).xy;
  vec2 raw3 = texture(uPathTexture, vec2((float(idx3) + 0.5) / 64.0, 0.5)).xy;
  // X: Expand from center to compensate for aspectRatio division at render
  // Y: Flip for coordinate system conversion
  float cx = 0.5;  // center X
  vec2 p0 = vec2(cx + (raw0.x - cx) * uAspectRatio, 1.0 - raw0.y);
  vec2 p1 = vec2(cx + (raw1.x - cx) * uAspectRatio, 1.0 - raw1.y);
  vec2 p2 = vec2(cx + (raw2.x - cx) * uAspectRatio, 1.0 - raw2.y);
  vec2 p3 = vec2(cx + (raw3.x - cx) * uAspectRatio, 1.0 - raw3.y);
  
  // Interpolate along path
  vec2 pathPos = catmullRom(p0, p1, p2, p3, frac);
  
  // Blend from orb center toward path based on t
  // At t=0, particle is at orb edge (start of tentacle)
  // As t increases, particle moves along path toward tip
  float edgeDist = 0.18;  // Orb edge distance from center
  
  // Get direction to FIRST MOUSE POINT (index 1), not center (index 0)
  // Since index 0 is now center, p0-orbCenter would be (0,0) at t=0!
  vec2 rawFirstMouse = texture(uPathTexture, vec2(1.5 / 64.0, 0.5)).xy;
  vec2 firstMousePoint = vec2(cx + (rawFirstMouse.x - cx) * uAspectRatio, 1.0 - rawFirstMouse.y);
  vec2 dirToFirstPoint = normalize(firstMousePoint - orbCenter);
  vec2 tentacleStart = orbCenter + dirToFirstPoint * edgeDist;
  
  // Smoothly blend from tentacle start to path position
  float startBlend = smoothstep(0.0, 0.15, t);
  return mix(tentacleStart, pathPos, startBlend);
}

// Get direction at a point along the path (for perpendicular wave motion)
// samplePath already returns aspect-corrected positions, so this works correctly
vec2 getPathDirection(float t) {
  float delta = 0.02;
  vec2 center = vec2(0.5, 0.5);
  vec2 p1 = samplePath(max(t - delta, 0.0), center);
  vec2 p2 = samplePath(min(t + delta, 1.0), center);
  vec2 dir = p2 - p1;
  float len = length(dir);
  return len > 0.001 ? dir / len : vec2(1.0, 0.0);
}

// Snake-like wave motion perpendicular to path direction
vec2 tentacleWave(float t, float time, float particleId, vec2 pathDir) {
  // Perpendicular direction
  vec2 perp = vec2(-pathDir.y, pathDir.x);
  
  // Multiple wave frequencies for organic feel
  float wave1 = sin(t * 12.0 - time * 3.0 + particleId * 1.5) * 0.015;
  float wave2 = sin(t * 20.0 - time * 4.5 + particleId * 2.3) * 0.008;
  float wave3 = sin(t * 6.0 - time * 1.5) * 0.02;
  
  // Amplitude varies along tentacle - small at base, larger in middle, small at tip
  float ampEnvelope = sin(t * 3.14159) * 0.8 + 0.2;
  
  float totalWave = (wave1 + wave2 + wave3) * ampEnvelope;
  
  return perp * totalWave;
}

// Check if particle is in the narrow tentacle cone
// Uses the PATH TIP direction (newest path point) so cone matches where tentacle actually goes
float getTentacleSelection(float particleAngle, float particleId) {
  vec2 center = vec2(0.5, 0.5);
  
  // Get direction from the FIRST path point (where tentacle exits the orb)
  // This ensures the cone selects particles at the orb edge matching the tentacle base
  // The selected particles then get repositioned along the full path by samplePath()
  vec2 targetDir;
  if (uPathLength >= 2.0) {
    // Sample the first mouse point (index 1, since index 0 is center)
    vec2 rawFirst = texture(uPathTexture, vec2(1.5 / 64.0, 0.5)).xy;
    // Apply same transforms as samplePath: X expand, Y flip
    vec2 transformedFirst = vec2(
      center.x + (rawFirst.x - center.x) * uAspectRatio,
      1.0 - rawFirst.y
    );
    targetDir = transformedFirst - center;
  } else {
    // No path — use mouse position as fallback
    vec2 transformedMouse = vec2(
      center.x + (uMousePos.x - center.x) * uAspectRatio,
      1.0 - uMousePos.y
    );
    targetDir = transformedMouse - center;
  }
  vec2 toMouse = targetDir;
  float baseAngle = atan(toMouse.y, toMouse.x);
  
  // Angle difference between particle and tentacle base direction
  float angleDiff = particleAngle - baseAngle;
  // Normalize to [-PI, PI]
  angleDiff = mod(angleDiff + 3.14159265, 6.28318530718) - 3.14159265;
  
  // NARROW CONE: only particles within ~15 degrees (0.26 radians) of tentacle direction
  float coneWidth = 0.26;
  
  // Smooth falloff from center of cone
  float coneStrength = 1.0 - smoothstep(0.0, coneWidth, abs(angleDiff));
  
  // Additional selection based on particle ID - only some particles in cone join tentacle
  float idNoise = fract(sin(particleId * 127.1 + particleAngle * 311.7) * 43758.5453);
  float idSelection = step(0.35, idNoise);  // ~65% of particles in cone are selected
  
  return coneStrength * idSelection;
}

// Color palette - designed for maximum distinction
const vec3 teal = vec3(0.0, 0.83, 0.67);       // #00D4AA - Idle
const vec3 cyan = vec3(0.0, 0.83, 1.0);        // #00D4FF - Idle accent
const vec3 purple = vec3(0.6, 0.4, 1.0);       // #9966FF - Thinking
const vec3 gold = vec3(1.0, 0.84, 0.0);        // #FFD700 - Thinking accent
const vec3 electricBlue = vec3(0.0, 0.67, 1.0);// #00AAFF - Working
const vec3 whiteBlue = vec3(0.88, 0.94, 1.0);  // #E0F0FF - Working core
const vec3 emerald = vec3(0.0, 0.8, 0.53);     // #00CC88 - Typing
const vec3 mint = vec3(0.5, 1.0, 0.82);        // #80FFD0 - Typing core
const vec3 periwinkle = vec3(0.53, 0.53, 0.87);// #8888DD - Waiting
const vec3 white = vec3(1.0, 1.0, 1.0);        // #FFFFFF - Waiting core
const vec3 hotOrange = vec3(1.0, 0.4, 0.0);    // #FF6600 - Error core
const vec3 warningRed = vec3(1.0, 0.2, 0.2);   // #FF3333 - Error edge

// Returns edge and core colors for a state
// Returns: mat2x3 where [0] = edge, [1] = core (packed as 2 vec3s)
void getStateColors(float state, out vec3 edgeColor, out vec3 coreColor) {
  if (state < 0.5) {
    // IDLE: Calm teal/cyan
    edgeColor = teal;
    coreColor = cyan;
  }
  else if (state < 1.5) {
    // THINKING: Purple/gold neurons
    edgeColor = purple;
    coreColor = gold;
  }
  else if (state < 2.5) {
    // WORKING: Electric blue with white-blue core
    edgeColor = electricBlue;
    coreColor = whiteBlue;
  }
  else if (state < 3.5) {
    // TYPING: Emerald green with mint core
    edgeColor = emerald;
    coreColor = mint;
  }
  else if (state < 4.5) {
    // WAITING: Periwinkle blue with white core
    edgeColor = periwinkle;
    coreColor = white;
  }
  else {
    // ERROR: Hot orange core, red edges
    edgeColor = warningRed;
    coreColor = hotOrange;
  }
}

void main() {
  // Get particle data
  int texWidth = textureSize(uBasePositions, 0).x;
  int x = gl_VertexID % texWidth;
  int y = gl_VertexID / texWidth;
  vec2 texCoord = (vec2(x, y) + 0.5) / vec2(textureSize(uBasePositions, 0));
  
  vec4 baseData = texture(uBasePositions, texCoord);
  vec2 basePos = baseData.xy;
  float particleId = baseData.z;
  
  vec2 center = vec2(0.5, 0.5);
  vec2 toCenter = basePos - center;
  float baseDist = length(toCenter);
  float baseAngle = atan(toCenter.y, toCenter.x);
  
  // ========================================
  // SMOOTH TRANSITION - Interpolate state parameters
  // ========================================
  
  // Smooth easing function (ease-in-out cubic)
  float t = uTransitionProgress;
  t = t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
  
  // Get motion params for both states and interpolate
  vec4 prevParams = getStateMotionParams(uPrevState);
  vec4 currParams = getStateMotionParams(uState);
  vec4 params = mix(prevParams, currParams, t);
  
  float curlStrength = params.x;
  float curlSpeed = params.y;
  // Note: rotationSpeed (params.z) is handled separately for phase-continuous transitions
  float breatheSpeed = params.w;
  
  // Fixed parameters (same for all states)
  float curlScale = 2.8;
  float breatheAmount = 0.035;
  float particleAlpha = 0.75;
  
  // Glow intensity - interpolate base glow
  float prevGlow = getStateGlow(uPrevState);
  float currGlow = getStateGlow(uState);
  float glowIntensity = mix(prevGlow, currGlow, t);
  
  // Error state has pulsing glow overlay
  if (uState > 4.5) {
    // Fade in the pulse as transition progresses
    glowIntensity += t * sin(uTime * 5.0) * 0.3;
  }
  if (uPrevState > 4.5 && uState < 4.5) {
    // Fade out the pulse when leaving error state
    glowIntensity += (1.0 - t) * sin(uTime * 5.0) * 0.3;
  }
  
  // ========================================
  // CURL NOISE MOTION - Fluid swirls!
  // ========================================
  
  // Each particle samples curl noise at its position
  // This creates smooth, swirling, fluid-like motion
  vec2 curl = curlNoise(basePos * curlScale, uTime * curlSpeed + particleId * 0.5);
  
  // ========================================
  // ARM-BASED ROTATION WITH NEAREST-ARM ATTRACTION
  // ========================================
  
  // Base rotation - UNIFORM speed for all particles to preserve arm structure
  // (Differential rotation causes arms to wind up and dissolve over time)
  float rotationSpeed = currParams.z;
  float baseRotation = uTime * rotationSpeed;
  
  // Get arm configuration
  // IMPORTANT: Don't interpolate arm count! Use target state immediately.
  // Interpolating arm count causes arms to shift positions, making particles chase moving targets.
  // Instead, particles naturally drift to nearest arm in the new configuration.
  vec2 prevArms = getStateArmConfig(uPrevState);
  vec2 currArms = getStateArmConfig(uState);
  float armCount = currArms.x;  // Use target arm count immediately
  // Fade attraction during transition for gentler handoff
  float armAttraction = mix(prevArms.y * 0.3, currArms.y, t);  // Start weaker, ramp up
  
  // Current angle after base rotation
  float currentAngle = baseAngle + baseRotation;
  
  // Find nearest arm and calculate attraction
  float nearestArmAngle = getNearestArmAngle(currentAngle, armCount, baseRotation);
  
  // Smoothly attract particle toward nearest arm
  // The attraction is stronger at edges, subtle at center (core stays round)
  float edgeFactor = smoothstep(0.05, 0.2, baseDist);
  float angleDiff = nearestArmAngle - currentAngle;
  // Normalize angle difference to [-PI, PI]
  angleDiff = mod(angleDiff + 3.14159265, 6.28318530718) - 3.14159265;
  
  // Apply attraction (particles drift toward nearest arm)
  // Low multiplier = slow, gentle drift over time
  float newAngle = currentAngle + angleDiff * armAttraction * edgeFactor * 3.0;
  
  // Breathing - radial pulsing
  float breathe = 1.0 + sin(uTime * breatheSpeed + baseDist * 8.0) * breatheAmount;
  
  float newDist = baseDist * breathe;
  
  vec2 rotatedPos = center + vec2(cos(newAngle), sin(newAngle)) * newDist;
  
  // Apply curl noise offset
  vec2 animatedPos = rotatedPos + curl * curlStrength;
  
  // ========================================
  // MOUSE INTERACTION - Path-Following Tentacle
  // ========================================
  // Tentacle grows along the path the mouse traveled.
  // When retracting, it follows the same path back.
  // Only ~5% of particles form the tentacle - rest stays spherical.
  
  float mouseGlow = 0.0;  // Extra glow for tentacle particles
  
  if (uTentacleExtension > 0.01 && uPathLength >= 1.0) {
    // Particle's base angle from orb center (use BASE position, not animated)
    float particleAngle = baseAngle;
    
    // Check if this particle should be part of the tentacle
    // Selection is based on the FIRST point in path (stable direction)
    float tentacleSelection = getTentacleSelection(particleAngle, particleId);
    
    // Also require particle to be on the OUTER part of the orb
    // Inner core particles stay put
    float outerFactor = smoothstep(0.08, 0.18, baseDist);
    tentacleSelection *= outerFactor;
    
    // Final tentacle membership
    if (tentacleSelection > 0.1) {
      // ========================================
      // PATH-FOLLOWING TENTACLE EXTENSION
      // ========================================
      
      // Position along tentacle based on original distance from center
      // Outer particles go to the tip, inner ones stay closer to base
      float normalizedDist = (baseDist - 0.08) / 0.12;  // 0 at inner edge, 1 at outer edge
      normalizedDist = clamp(normalizedDist, 0.0, 1.0);
      
      // t value for this particle along the tentacle (0 = base, 1 = tip)
      // Modulate by tentacle extension - as extension grows, more of the path is used
      float tentacleT = normalizedDist * uTentacleExtension;
      
      // Sample position along the stored path
      vec2 pathPos = samplePath(tentacleT, center);
      
      // Get path direction at this point for perpendicular wave motion
      vec2 pathDir = getPathDirection(tentacleT);
      
      // Add organic wave motion perpendicular to path
      vec2 waveOffset = tentacleWave(tentacleT, uTime, particleId, pathDir);
      
      // Final tentacle position
      vec2 tentaclePos = pathPos + waveOffset;
      
      // Blend between normal orb position and tentacle position
      float blendFactor = smoothstep(0.0, 0.3, tentacleSelection) * uTentacleExtension;
      animatedPos = mix(animatedPos, tentaclePos, blendFactor);
      
      // Glow increases toward tip
      mouseGlow = tentacleT * 0.7 * tentacleSelection;
      
      // Extra bright particles at the very tip
      if (tentacleT > 0.85) {
        mouseGlow += (tentacleT - 0.85) * 2.5;
      }
    }
  }
  
  // ========================================
  // BOUNDS CHECK
  // ========================================
  // Tentacle can reach 90%+ of screen (diagonal ~1.41 in normalized coords)
  // Non-tentacle particles stay within orb bounds
  
  vec2 offset = animatedPos - center;
  float dist = length(offset);
  
  // For non-tentacle particles (mouseGlow < 0.1), keep within orb
  // For tentacle particles, allow extended reach across entire screen
  float maxRadius = mix(0.38, 2.5, smoothstep(0.0, 0.3, mouseGlow));  // Tentacle can reach 2.5 units (well past corners)
  if (dist > maxRadius) {
    animatedPos = center + normalize(offset) * maxRadius;
  }
  
  // Convert to clip space and apply aspect ratio correction
  // This keeps the orb circular on non-square canvases
  vec2 clipPos = animatedPos * 2.0 - 1.0;
  
  // Correct for aspect ratio: compress wider dimension to maintain circle
  if (uAspectRatio > 1.0) {
    // Canvas is wider than tall - compress X
    clipPos.x /= uAspectRatio;
  } else if (uAspectRatio < 1.0) {
    // Canvas is taller than wide - compress Y
    clipPos.y *= uAspectRatio;
  }
  
  gl_Position = vec4(clipPos, 0.0, 1.0);
  
  // ========================================
  // POINT SIZE - Larger, softer particles
  // ========================================
  
  float shimmer = 0.8 + 0.2 * sin(uTime * 4.0 + particleId * 15.0);
  
  // Particles near center are slightly larger (dense core)
  float coreFactor = 1.0 + (1.0 - baseDist * 3.0) * 0.3;
  coreFactor = max(coreFactor, 0.7);
  
  // Balanced size - not too big, not too small
  gl_PointSize = uPointSize * shimmer * coreFactor * 1.3;
  
  // ========================================
  // COLOR - Smooth interpolation between states!
  // ========================================
  
  // Color based on position
  float colorPhase = newAngle * 0.3 + uTime * 0.2 + baseDist * 5.0;
  float colorMix = sin(colorPhase) * 0.5 + 0.5;
  
  // Color core factor - inner particles get core color, outer get edge color
  float colorCore = 1.0 - smoothstep(0.0, 0.15, baseDist);
  
  // Get colors for both states
  vec3 prevEdge, prevCore, currEdge, currCore;
  getStateColors(uPrevState, prevEdge, prevCore);
  getStateColors(uState, currEdge, currCore);
  
  // Interpolate the palettes
  vec3 edgeColor = mix(prevEdge, currEdge, t);
  vec3 coreColor = mix(prevCore, currCore, t);
  
  // Build the base color from edge/core
  vec3 color = mix(edgeColor, coreColor, colorCore);
  
  // Apply color variation based on state type
  // We need to interpolate this too for smooth transitions
  float idleMix = 1.0 - smoothstep(0.0, 0.5, uState);
  float prevIdleMix = 1.0 - smoothstep(0.0, 0.5, uPrevState);
  float idleBlend = mix(prevIdleMix, idleMix, t);
  
  // Idle has more cyan tint variation
  color = mix(color, mix(color, color * vec3(0.8, 1.1, 1.2), colorMix * 0.5), idleBlend);
  
  // Thinking state sparkle - fade it based on state proximity
  float thinkingMix = 1.0 - abs(uState - 1.0);
  float prevThinkingMix = 1.0 - abs(uPrevState - 1.0);
  float sparkleBlend = mix(prevThinkingMix, thinkingMix, t);
  
  if (sparkleBlend > 0.5 && hash(particleId + floor(uTime * 8.0)) > 0.95) {
    color = mix(color, vec3(1.0, 0.95, 0.8), sparkleBlend);  // Sparkle
  }
  
  // Error state flickering - fade based on error state proximity
  float errorMix = smoothstep(4.5, 5.5, uState);
  float prevErrorMix = smoothstep(4.5, 5.5, uPrevState);
  float errorBlend = mix(prevErrorMix, errorMix, t);
  
  if (errorBlend > 0.1) {
    color = mix(color, hotOrange * 1.3, hash(particleId + floor(uTime * 10.0)) * 0.4 * errorBlend);
    if (hash(particleId * 2.0 + floor(uTime * 15.0)) > 0.92) {
      color = mix(color, vec3(1.0, 0.9, 0.7), errorBlend);  // Hot flash
    }
  }
  
  // Waiting state extra bright core
  float waitingMix = 1.0 - abs(uState - 4.0);
  float prevWaitingMix = 1.0 - abs(uPrevState - 4.0);
  float waitingBlend = mix(prevWaitingMix, waitingMix, t);
  
  if (waitingBlend > 0.5) {
    color = mix(color, color * (1.0 + colorCore * 0.5 * waitingBlend), 1.0);
  }
  
  // Inner particles brighter (glowing core)
  float coreGlow = 1.0 + (1.0 - baseDist * 4.0) * 0.5;
  coreGlow = max(coreGlow, 0.5);
  
  // Apply brightness and glow
  float brightness = glowIntensity * coreGlow * uBrightness;
  
  // Add mouse interaction glow
  brightness += mouseGlow * 0.5;
  
  // Mouse-affected particles get slightly brighter, more saturated color
  vec3 mouseHighlight = mix(color, vec3(1.0, 0.95, 0.9), mouseGlow * 0.3);
  color = mix(color, mouseHighlight, mouseGlow);
  
  vColor = vec4(color * brightness, particleAlpha);
  vBrightness = brightness;
  vMouseGlow = mouseGlow;
}
`;

// Particle fragment shader - softer, glowier, with mouse interaction effects
const PARTICLE_FS = `#version 300 es
precision highp float;

in vec4 vColor;
in float vBrightness;
in float vMouseGlow;
out vec4 fragColor;

void main() {
  vec2 coord = gl_PointCoord * 2.0 - 1.0;
  float dist = length(coord);
  
  // Very soft falloff for fluffy particles
  float alpha = 1.0 - smoothstep(0.0, 1.0, dist);
  alpha = alpha * alpha * alpha;  // Even softer
  
  // Strong inner glow
  float glow = exp(-dist * 1.8) * vBrightness;
  
  // Extra glow for mouse-affected particles (creates brighter tentacle tips)
  float mouseGlowEffect = exp(-dist * 1.2) * vMouseGlow * 0.5;
  
  // Combine
  vec3 finalColor = vColor.rgb * (1.0 + glow * 0.8 + mouseGlowEffect);
  float finalAlpha = vColor.a * alpha;
  
  // Slightly larger apparent size for glowing tentacle particles
  finalAlpha = mix(finalAlpha, min(finalAlpha * 1.3, vColor.a), vMouseGlow * 0.3);
  
  // Premultiplied alpha for better blending
  fragColor = vec4(finalColor * finalAlpha, finalAlpha);
}
`;

// Fullscreen quad vertex shader (for bloom passes)
const FULLSCREEN_VS = `#version 300 es
precision highp float;

out vec2 vTexCoord;

void main() {
  // Fullscreen triangle
  float x = float((gl_VertexID & 1) << 2);
  float y = float((gl_VertexID & 2) << 1);
  vTexCoord = vec2(x, y) * 0.5;
  gl_Position = vec4(x - 1.0, y - 1.0, 0.0, 1.0);
}
`;

// Bloom bright extraction
const BLOOM_BRIGHT_FS = `#version 300 es
precision highp float;

uniform sampler2D uTexture;
uniform float uThreshold;

in vec2 vTexCoord;
out vec4 fragColor;

void main() {
  vec4 color = texture(uTexture, vTexCoord);
  
  // Extract bright parts (luminance-based)
  float luminance = dot(color.rgb, vec3(0.299, 0.587, 0.114));
  
  // Soft threshold
  float brightness = max(0.0, luminance - uThreshold);
  brightness = brightness / (brightness + 1.0);  // Soft knee
  
  fragColor = vec4(color.rgb * brightness, 1.0);
}
`;

// Gaussian blur (horizontal or vertical)
const BLUR_FS = `#version 300 es
precision highp float;

uniform sampler2D uTexture;
uniform vec2 uDirection;  // (1,0) for horizontal, (0,1) for vertical
uniform vec2 uResolution;

in vec2 vTexCoord;
out vec4 fragColor;

void main() {
  vec2 texelSize = 1.0 / uResolution;
  vec4 result = vec4(0.0);
  
  // 9-tap gaussian blur
  float weights[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  
  result += texture(uTexture, vTexCoord) * weights[0];
  
  for (int i = 1; i < 5; i++) {
    vec2 offset = uDirection * texelSize * float(i) * 2.0;
    result += texture(uTexture, vTexCoord + offset) * weights[i];
    result += texture(uTexture, vTexCoord - offset) * weights[i];
  }
  
  fragColor = result;
}
`;

// Final composite (combine scene + bloom)
const COMPOSITE_FS = `#version 300 es
precision highp float;

uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomIntensity;

in vec2 vTexCoord;
out vec4 fragColor;

void main() {
  vec4 scene = texture(uScene, vTexCoord);
  vec4 bloom = texture(uBloom, vTexCoord);
  
  // Add bloom glow
  vec3 result = scene.rgb + bloom.rgb * uBloomIntensity;
  
  // Slight tone mapping for HDR feel
  result = result / (result + 1.0);
  
  fragColor = vec4(result, scene.a);
}
`;

// ============================================
// WEBGL UTILITIES
// ============================================

function createShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error('Shader compile error:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram | null {
  const vs = createShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = createShader(gl, gl.FRAGMENT_SHADER, fsSource);
  
  if (!vs || !fs) return null;
  
  const program = gl.createProgram();
  if (!program) return null;
  
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error('Program link error:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  
  return program;
}

// Create a framebuffer with color attachment
function createFramebuffer(gl: WebGL2RenderingContext, width: number, height: number): {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
} | null {
  const framebuffer = gl.createFramebuffer();
  const texture = gl.createTexture();
  
  if (!framebuffer || !texture) return null;
  
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    console.error('Framebuffer incomplete:', status);
    return null;
  }
  
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  
  return { framebuffer, texture };
}

// ============================================
// TRANSITION CONFIG
// ============================================

const TRANSITION_DURATION_MS = 500; // 0.5 seconds for smooth state transitions
const PATH_LENGTH = 64;  // Number of points in path history for tentacle

// ============================================
// MAIN COMPONENT
// ============================================

function getOptimalParticleCount(requested: number): number {
  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return Math.min(requested, 10000);
  
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : '';
  const isIntegrated = /Intel|HD Graphics|UHD Graphics|Iris/i.test(renderer);
  
  if (isMobile) return Math.min(requested, 20000);
  if (isIntegrated) return Math.min(requested, 35000);
  return requested;
}

interface Resources {
  particleProgram: WebGLProgram | null;
  brightProgram: WebGLProgram | null;
  blurProgram: WebGLProgram | null;
  compositeProgram: WebGLProgram | null;
  positionTexture: WebGLTexture | null;
  sceneFbo: { framebuffer: WebGLFramebuffer; texture: WebGLTexture } | null;
  brightFbo: { framebuffer: WebGLFramebuffer; texture: WebGLTexture } | null;
  blurFbo1: { framebuffer: WebGLFramebuffer; texture: WebGLTexture } | null;
  blurFbo2: { framebuffer: WebGLFramebuffer; texture: WebGLTexture } | null;
}

function NimOrbWebGLInner({
  state = 'idle',
  subAgents = [],
  onOrbClick,
  onFpsUpdate,
  particleCount = 40000,
  size = 600,
  width: propWidth,
  height: propHeight,
  showFps = false,
  enableTentacles = true
}: NimOrbWebGLProps) {
  // Use explicit width/height if provided, otherwise fall back to size
  const canvasWidth = propWidth ?? size;
  const canvasHeight = propHeight ?? size;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const animationRef = useRef<number>(0);
  const timeRef = useRef(0);
  const lastTimeRef = useRef(0);
  const stateRef = useRef(state);
  const initializedRef = useRef(false);
  const stoppedRef = useRef(false);  // Flag to stop animation loop on cleanup
  const fpsRef = useRef({ frames: 0, lastTime: 0, fps: 60 });
  const fpsDisplayRef = useRef<HTMLSpanElement>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef<HTMLDivElement>(null);
  
  // Debug: Instance ID to track StrictMode double-mount issues
  const instanceIdRef = useRef(Math.random().toString(36).substring(2, 6));
  
  // Mouse interaction refs
  const mousePosRef = useRef({ x: 0.5, y: 0.5 });  // Normalized 0-1 coords
  const mouseActiveRef = useRef(false);
  const mouseInfluenceRef = useRef(0);  // Smoothed 0-1 value
  const mouseDistRef = useRef(1.0);  // Distance from orb center
  const lastMouseMoveRef = useRef(0);  // Timestamp for timeout detection
  
  // Path-following tentacle refs (distance-based model from Canvas2D prototype)
  const pathHistoryRef = useRef<Float32Array>(new Float32Array(PATH_LENGTH * 2));  // x,y pairs
  const pathLengthRef = useRef(0);  // Current number of valid points in path
  const pathTextureRef = useRef<WebGLTexture | null>(null);  // Texture for path data
  
  // Distance-based tentacle state (ported from TentacleDebug.tsx)
  const tipDistanceRef = useRef(0);  // Absolute distance along path (normalized units)
  const trackingStartedRef = useRef(false);  // Has 1.5s delay passed?
  const mouseEnteredTimeRef = useRef(0);  // When mouse first entered
  const touchRetractTargetRef = useRef(-1);  // -1 = not retracting, >= 0 = target distance
  const touchTrimIndexRef = useRef(-1);  // Where to trim history when retraction completes
  const lastTouchTimeRef = useRef(0);  // For touch cooldown
  
  // Constants (matching TentacleDebug.tsx)
  const TENTACLE_SPEED_PX = 100;  // pixels per second
  const TRACKING_DELAY = 1500;  // 1.5 seconds before tracking starts
  const TOUCH_RADIUS_PX = 30;  // How close mouse needs to be to "touch" tentacle
  const TOUCH_RETRACT_SPEED_PX = 500;  // Fast retraction speed
  const TOUCH_COOLDOWN = 500;  // 0.5s between touches
  
  // Transition tracking for smooth state changes
  const prevStateRef = useRef<OrbState>(state);
  const transitionStartRef = useRef<number>(0);
  const transitionProgressRef = useRef<number>(1); // 1 = no transition in progress
  const transitionTimeRef = useRef<number>(0); // Simulation time (uTime) when transition started
  const needsTransitionTimeUpdate = useRef(false); // Flag to update transitionTimeRef in animation loop
  
  void subAgents;
  
  const resourcesRef = useRef<Resources>({
    particleProgram: null,
    brightProgram: null,
    blurProgram: null,
    compositeProgram: null,
    positionTexture: null,
    sceneFbo: null,
    brightFbo: null,
    blurFbo1: null,
    blurFbo2: null
  });

  // Detect state changes and start transition
  // Note: transitionTimeRef is set in the animation loop where timeRef.current is accurate
  if (state !== stateRef.current) {
    prevStateRef.current = stateRef.current;
    stateRef.current = state;
    transitionStartRef.current = performance.now();
    transitionProgressRef.current = 0;
    needsTransitionTimeUpdate.current = true;
  }

  const actualParticleCount = useMemo(() => {
    return getOptimalParticleCount(particleCount);
  }, [particleCount]);

  const textureSize = useMemo(() => {
    return Math.ceil(Math.sqrt(actualParticleCount));
  }, [actualParticleCount]);

  // Initialize WebGL
  useEffect(() => {
    if (initializedRef.current) return;
    
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    console.log(`🔵 [${instanceIdRef.current}] NimOrb Fluid: Starting...`);
    initializedRef.current = true;
    stoppedRef.current = false;  // Reset stopped flag for this mount

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,  // We do our own AA with bloom
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });

    if (!gl) {
      console.error('WebGL 2.0 not supported');
      if (fallbackRef.current) fallbackRef.current.classList.add('nim-orb-webgl__fallback--visible');
      if (loadingRef.current) loadingRef.current.style.display = 'none';
      return;
    }

    // Required extensions
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalfFloat = gl.getExtension('EXT_color_buffer_half_float');
    if (!extFloat && !extHalfFloat) {
      console.error('Float framebuffers not supported');
      if (fallbackRef.current) fallbackRef.current.classList.add('nim-orb-webgl__fallback--visible');
      if (loadingRef.current) loadingRef.current.style.display = 'none';
      return;
    }
    
    if (loadingRef.current) loadingRef.current.style.display = 'none';
    console.log('🔵 WebGL2 ready');

    glRef.current = gl;
    const res = resourcesRef.current;

    // Create shader programs
    res.particleProgram = createProgram(gl, PARTICLE_VS, PARTICLE_FS);
    res.brightProgram = createProgram(gl, FULLSCREEN_VS, BLOOM_BRIGHT_FS);
    res.blurProgram = createProgram(gl, FULLSCREEN_VS, BLUR_FS);
    res.compositeProgram = createProgram(gl, FULLSCREEN_VS, COMPOSITE_FS);
    
    if (!res.particleProgram || !res.brightProgram || !res.blurProgram || !res.compositeProgram) {
      console.error('❌ Failed to create shaders');
      return;
    }
    console.log('🔵 Shaders compiled');

    // Create framebuffers for bloom
    const w = canvas.width;
    const h = canvas.height;
    const bloomScale = 0.5;  // Bloom at half resolution for performance
    
    res.sceneFbo = createFramebuffer(gl, w, h);
    res.brightFbo = createFramebuffer(gl, Math.floor(w * bloomScale), Math.floor(h * bloomScale));
    res.blurFbo1 = createFramebuffer(gl, Math.floor(w * bloomScale), Math.floor(h * bloomScale));
    res.blurFbo2 = createFramebuffer(gl, Math.floor(w * bloomScale), Math.floor(h * bloomScale));
    
    if (!res.sceneFbo || !res.brightFbo || !res.blurFbo1 || !res.blurFbo2) {
      console.error('❌ Failed to create framebuffers');
      return;
    }
    console.log('🔵 Framebuffers created');

    // Create particle positions
    const positionData = new Float32Array(textureSize * textureSize * 4);
    const orbCenter = { x: 0.5, y: 0.5 };
    const orbRadius = 0.18;  // Slightly larger base

    for (let i = 0; i < textureSize * textureSize; i++) {
      const idx = i * 4;
      
      // Fibonacci sphere for even distribution
      const phi = Math.acos(1 - 2 * (i + 0.5) / (textureSize * textureSize));
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      
      // Gaussian-ish radius distribution (more particles near center)
      const u = Math.random();
      const r = orbRadius * Math.sqrt(u) * (0.6 + Math.random() * 0.6);
      
      positionData[idx + 0] = orbCenter.x + Math.sin(phi) * Math.cos(theta) * r;
      positionData[idx + 1] = orbCenter.y + Math.sin(phi) * Math.sin(theta) * r;
      positionData[idx + 2] = i / (textureSize * textureSize);  // Particle ID
      positionData[idx + 3] = 0;
    }

    const positionTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, positionTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, textureSize, textureSize, 0, gl.RGBA, gl.FLOAT, positionData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    
    res.positionTexture = positionTexture;
    console.log(`🔵 Created ${actualParticleCount} particles`);

    // Create path texture for tentacle (64x1, RG32F for x,y positions)
    const pathTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, pathTexture);
    // Initialize with zeros (orb center)
    const pathInitData = new Float32Array(PATH_LENGTH * 4);  // RGBA format
    for (let i = 0; i < PATH_LENGTH; i++) {
      pathInitData[i * 4] = 0.5;      // x = center
      pathInitData[i * 4 + 1] = 0.5;  // y = center
      pathInitData[i * 4 + 2] = 0;
      pathInitData[i * 4 + 3] = 1;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, PATH_LENGTH, 1, 0, gl.RGBA, gl.FLOAT, pathInitData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    pathTextureRef.current = pathTexture;
    console.log('🔵 Created path texture for tentacle');

    // Animation loop
    const animate = (timestamp: number) => {
      // Check if we should stop (cleanup was called)
      if (stoppedRef.current) {
        console.log(`🛑 [${instanceIdRef.current}] Animation stopped by cleanup`);
        return;
      }
      
      if (!glRef.current) return;
      
      const gl = glRef.current;
      const r = resourcesRef.current;
      if (!r.particleProgram || !r.positionTexture || !r.sceneFbo) return;

      // Delta time
      const dt = Math.min((timestamp - lastTimeRef.current) / 1000, 0.05);
      lastTimeRef.current = timestamp;
      timeRef.current += dt;
      
      // Update transition time when a new transition starts
      if (needsTransitionTimeUpdate.current) {
        transitionTimeRef.current = timeRef.current;
        needsTransitionTimeUpdate.current = false;
      }

      // ========================================
      // MOUSE INFLUENCE SMOOTHING
      // ========================================
      // Smooth interpolation for organic feel
      const targetInfluence = mouseActiveRef.current ? 1.0 : 0.0;
      const influenceSpeed = mouseActiveRef.current ? 4.0 : 2.0;  // Faster in, slower out
      const influenceDelta = (targetInfluence - mouseInfluenceRef.current) * Math.min(dt * influenceSpeed, 1.0);
      mouseInfluenceRef.current = Math.max(0, Math.min(1, mouseInfluenceRef.current + influenceDelta));
      
      // Timeout detection - if mouse hasn't moved in a while, decay influence
      const timeSinceMouseMove = timestamp - lastMouseMoveRef.current;
      if (timeSinceMouseMove > 15000) {  // 15 seconds of no movement
        mouseActiveRef.current = false;
      }
      
      // ========================================
      // TENTACLE DISTANCE-BASED MOVEMENT (ported from TentacleDebug.tsx)
      // ========================================
      let tentacleExtension = 0;  // Default: no tentacle
      const pathLength = pathLengthRef.current;
      const path = pathHistoryRef.current;
      
      if (enableTentacles) {
      const maxDim = Math.max(canvas.width, canvas.height);
      
      // Build full path with center as first point: [center, ...mouseHistory]
      // Calculate cumulative distances along path (in normalized coords)
      const pathDist: number[] = [0];  // Distance to each point from start
      let prevX = 0.5, prevY = 0.5;  // Start from center
      
      for (let i = 0; i < pathLength; i++) {
        const px = path[i * 2];
        const py = path[i * 2 + 1];
        const segLen = Math.hypot(px - prevX, py - prevY);
        pathDist.push(pathDist[pathDist.length - 1] + segLen);
        prevX = px;
        prevY = py;
      }
      const totalPathLen = pathDist[pathDist.length - 1];
      
      // Normalized speeds (convert pixels to normalized units)
      const normalizedSpeed = TENTACLE_SPEED_PX / maxDim;
      const normalizedRetractSpeed = TOUCH_RETRACT_SPEED_PX / maxDim;
      const touchRadiusNorm = TOUCH_RADIUS_PX / maxDim;
      
      // ========================================
      // TOUCH COLLISION DETECTION
      // ========================================
      // Check if mouse is touching the tentacle body (not tip)
      if (mouseActiveRef.current && tipDistanceRef.current > 0.05 && 
          touchRetractTargetRef.current < 0 && 
          timestamp - lastTouchTimeRef.current > TOUCH_COOLDOWN) {
        
        const mx = mousePosRef.current.x;
        const my = mousePosRef.current.y;
        
        // Check each segment for collision
        let checkX = 0.5, checkY = 0.5;  // Start from center
        for (let i = 0; i < pathLength; i++) {
          const px = path[i * 2];
          const py = path[i * 2 + 1];
          const segStartDist = pathDist[i];
          const segEndDist = pathDist[i + 1];
          
          // Only check segments that are part of the tentacle (behind tip)
          // And not the tip area (last 15% - curious zone)
          if (segEndDist < tipDistanceRef.current * 0.85 && segStartDist > 0.005) {
            // Point-to-line-segment distance
            const dx = px - checkX;
            const dy = py - checkY;
            const lenSq = dx * dx + dy * dy;
            
            let closestDist: number;
            let closestT = 0;
            
            if (lenSq < 0.00001) {
              closestDist = Math.hypot(mx - checkX, my - checkY);
            } else {
              const t = Math.max(0, Math.min(1, ((mx - checkX) * dx + (my - checkY) * dy) / lenSq));
              closestT = t;
              const projX = checkX + t * dx;
              const projY = checkY + t * dy;
              closestDist = Math.hypot(mx - projX, my - projY);
            }
            
            if (closestDist < touchRadiusNorm) {
              // TOUCHED! Start fast retraction
              const touchDist = segStartDist + closestT * (segEndDist - segStartDist);
              touchRetractTargetRef.current = touchDist;
              touchTrimIndexRef.current = i;
              lastTouchTimeRef.current = timestamp;
              console.log(`🐌 Touch detected at distance ${touchDist.toFixed(3)}, retracting to index ${i}`);
              break;
            }
          }
          checkX = px;
          checkY = py;
        }
      }
      
      // ========================================
      // TIP DISTANCE UPDATE
      // ========================================
      if (touchRetractTargetRef.current >= 0) {
        // Fast retraction to touch point (500px/sec)
        tipDistanceRef.current = Math.max(
          touchRetractTargetRef.current, 
          tipDistanceRef.current - normalizedRetractSpeed * dt
        );
        
        // Reached target?
        if (tipDistanceRef.current <= touchRetractTargetRef.current + 0.001) {
          // Trim history (keep path from center to touch)
          pathLengthRef.current = Math.max(1, touchTrimIndexRef.current);
          touchRetractTargetRef.current = -1;
          touchTrimIndexRef.current = -1;
        }
      } else if (mouseActiveRef.current && trackingStartedRef.current && totalPathLen > 0.01) {
        // Extend: advance tip by fixed distance per second
        tipDistanceRef.current = Math.min(totalPathLen, tipDistanceRef.current + normalizedSpeed * dt);
      } else {
        // Retract: move tip back toward center at 70% speed
        tipDistanceRef.current = Math.max(0, tipDistanceRef.current - normalizedSpeed * 0.7 * dt);
        
        // Clear history when fully retracted
        if (tipDistanceRef.current < 0.001) {
          pathLengthRef.current = 0;
          trackingStartedRef.current = false;
        }
      }
      
      // Calculate extension as ratio for shader (backward compatibility)
      tentacleExtension = totalPathLen > 0.001 ? Math.min(1, tipDistanceRef.current / totalPathLen) : 0;
      } // end if (enableTentacles)
      
      // ========================================
      // PATH TEXTURE UPDATE
      // ========================================
      // Upload current path to texture every frame (only if path exists)
      // Path format: [center, mouseHistory[0], mouseHistory[1], ...]
      // This matches the Canvas2D approach: fullPath = [center, ...mouseHistory]
      if (pathTextureRef.current && pathLength > 0) {
        const pathData = new Float32Array(PATH_LENGTH * 4);
        const pathHist = pathHistoryRef.current;
        
        // Index 0: CENTER (0.5, 0.5)
        pathData[0] = 0.5;
        pathData[1] = 0.5;
        pathData[2] = 0;
        pathData[3] = 1;
        
        // Index 1+: mouse history points
        for (let i = 1; i < PATH_LENGTH; i++) {
          const histIdx = i - 1;  // Offset by 1 since center is at 0
          if (histIdx < pathLength) {
            pathData[i * 4] = pathHist[histIdx * 2];        // x
            pathData[i * 4 + 1] = pathHist[histIdx * 2 + 1]; // y
          } else {
            // Pad with last valid position
            const lastHistIdx = pathLength - 1;
            pathData[i * 4] = pathHist[lastHistIdx * 2];
            pathData[i * 4 + 1] = pathHist[lastHistIdx * 2 + 1];
          }
          pathData[i * 4 + 2] = 0;
          pathData[i * 4 + 3] = 1;
        }
        
        gl.bindTexture(gl.TEXTURE_2D, pathTextureRef.current);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PATH_LENGTH, 1, gl.RGBA, gl.FLOAT, pathData);
      }

      // DEBUG: Per-frame logging disabled (was spamming console)
      
      // FPS tracking
      fpsRef.current.frames++;
      if (timestamp - fpsRef.current.lastTime >= 1000) {
        const currentFps = fpsRef.current.frames;
        fpsRef.current.fps = currentFps;
        fpsRef.current.frames = 0;
        fpsRef.current.lastTime = timestamp;
        if (fpsDisplayRef.current) {
          fpsDisplayRef.current.textContent = `${currentFps} FPS`;
          fpsDisplayRef.current.className = `fps-value ${currentFps < 30 ? 'low' : currentFps < 50 ? 'medium' : 'good'}`;
        }
        onFpsUpdate?.(currentFps);
      }

      // State mapping
      const stateMap: Record<OrbState, number> = {
        idle: 0,
        thinking: 1,
        'tool-use': 2,
        typing: 3,
        waiting: 4,
        error: 5
      };
      const stateValue = stateMap[stateRef.current] ?? 0;
      const prevStateValue = stateMap[prevStateRef.current] ?? 0;
      
      // Compute transition progress (0 → 1 over TRANSITION_DURATION_MS)
      const timeSinceTransition = timestamp - transitionStartRef.current;
      const rawProgress = Math.min(timeSinceTransition / TRANSITION_DURATION_MS, 1.0);
      transitionProgressRef.current = rawProgress;
      
      // State-based brightness - ALL SAME as thinking!
      const brightnessMap: Record<OrbState, number> = {
        idle: 1.3,
        thinking: 1.3,
        'tool-use': 1.3,
        typing: 1.3,
        waiting: 1.3,
        error: 1.3
      };
      // Interpolate brightness during transitions
      const prevBrightness = brightnessMap[prevStateRef.current] ?? 1.3;
      const currBrightness = brightnessMap[stateRef.current] ?? 1.3;
      const brightness = prevBrightness + (currBrightness - prevBrightness) * transitionProgressRef.current;
      
      // State-based bloom intensity - ALL SAME as thinking!
      const bloomMap: Record<OrbState, number> = {
        idle: 0.85,
        thinking: 0.85,
        'tool-use': 0.85,
        typing: 0.85,
        waiting: 0.85,
        error: 0.85
      };
      // Interpolate bloom intensity during transitions
      const prevBloom = bloomMap[prevStateRef.current] ?? 0.85;
      const currBloom = bloomMap[stateRef.current] ?? 0.85;
      const bloomIntensity = prevBloom + (currBloom - prevBloom) * transitionProgressRef.current;

      const w = canvas.width;
      const h = canvas.height;
      const bloomScale = 0.5;
      const bloomW = Math.floor(w * bloomScale);
      const bloomH = Math.floor(h * bloomScale);

      // ========================================
      // PASS 1: Render particles to scene FBO
      // ========================================
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.sceneFbo!.framebuffer);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.0, 0.0, 0.0, 0.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);  // Premultiplied alpha
      
      gl.useProgram(r.particleProgram);
      
      gl.uniform1i(gl.getUniformLocation(r.particleProgram, 'uBasePositions'), 0);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uTime'), timeRef.current);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uState'), stateValue);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uPrevState'), prevStateValue);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uTransitionProgress'), transitionProgressRef.current);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uTransitionTime'), transitionTimeRef.current);
      gl.uniform2f(gl.getUniformLocation(r.particleProgram, 'uResolution'), w, h);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uPointSize'), 4.5 * (w / 600));  // Balanced size
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uBrightness'), brightness);
      
      // Mouse interaction uniforms
      const uMousePosLoc = gl.getUniformLocation(r.particleProgram, 'uMousePos');
      const uAspectRatioLoc = gl.getUniformLocation(r.particleProgram, 'uAspectRatio');
      
      // DEBUG: Check uniform locations on first few frames
      if (fpsRef.current.frames < 5) {
        // console.log(`🔧 Uniform locations: uMousePos=${uMousePosLoc ? 'valid' : 'NULL!'} uAspectRatio=${uAspectRatioLoc ? 'valid' : 'NULL!'}`);
      }
      
      gl.uniform2f(uMousePosLoc, mousePosRef.current.x, mousePosRef.current.y);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uMouseActive'), 
                   mouseActiveRef.current ? 1.0 : 0.0);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uMouseDist'), mouseDistRef.current);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uMouseInfluence'), mouseInfluenceRef.current);
      gl.uniform1f(uAspectRatioLoc, w / h);
      
      // Path-following tentacle uniforms
      // pathLength + 1 to account for center point at index 0
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uPathLength'), pathLengthRef.current + 1);
      gl.uniform1f(gl.getUniformLocation(r.particleProgram, 'uTentacleExtension'), tentacleExtension);
      
      // Bind textures
      // Texture unit 0: particle base positions
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, r.positionTexture);
      
      // Texture unit 1: path data for tentacle
      gl.uniform1i(gl.getUniformLocation(r.particleProgram, 'uPathTexture'), 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, pathTextureRef.current);
      
      gl.drawArrays(gl.POINTS, 0, textureSize * textureSize);

      // ========================================
      // PASS 2: Extract bright areas
      // ========================================
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.brightFbo!.framebuffer);
      gl.viewport(0, 0, bloomW, bloomH);
      gl.disable(gl.BLEND);
      
      gl.useProgram(r.brightProgram!);
      gl.uniform1i(gl.getUniformLocation(r.brightProgram!, 'uTexture'), 0);
      gl.uniform1f(gl.getUniformLocation(r.brightProgram!, 'uThreshold'), 0.3);
      
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, r.sceneFbo!.texture);
      
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // ========================================
      // PASS 3: Horizontal blur
      // ========================================
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.blurFbo1!.framebuffer);
      
      gl.useProgram(r.blurProgram!);
      gl.uniform1i(gl.getUniformLocation(r.blurProgram!, 'uTexture'), 0);
      gl.uniform2f(gl.getUniformLocation(r.blurProgram!, 'uDirection'), 1.0, 0.0);
      gl.uniform2f(gl.getUniformLocation(r.blurProgram!, 'uResolution'), bloomW, bloomH);
      
      gl.bindTexture(gl.TEXTURE_2D, r.brightFbo!.texture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // ========================================
      // PASS 4: Vertical blur
      // ========================================
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.blurFbo2!.framebuffer);
      
      gl.uniform2f(gl.getUniformLocation(r.blurProgram!, 'uDirection'), 0.0, 1.0);
      
      gl.bindTexture(gl.TEXTURE_2D, r.blurFbo1!.texture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // ========================================
      // PASS 5: Composite to screen
      // ========================================
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.0, 0.0, 0.0, 0.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      
      gl.useProgram(r.compositeProgram!);
      gl.uniform1i(gl.getUniformLocation(r.compositeProgram!, 'uScene'), 0);
      gl.uniform1i(gl.getUniformLocation(r.compositeProgram!, 'uBloom'), 1);
      gl.uniform1f(gl.getUniformLocation(r.compositeProgram!, 'uBloomIntensity'), bloomIntensity);
      
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, r.sceneFbo!.texture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, r.blurFbo2!.texture);
      
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      animationRef.current = requestAnimationFrame(animate);
    };

    animationRef.current = requestAnimationFrame(animate);
    console.log(`🟢 [${instanceIdRef.current}] Animation started!`);
    
    return () => {
      console.log(`🔴 [${instanceIdRef.current}] Cleanup`);
      stoppedRef.current = true;  // Signal animate loop to stop
      cancelAnimationFrame(animationRef.current);
      initializedRef.current = false;
      
      if (glRef.current) {
        const gl = glRef.current;
        const r = resourcesRef.current;
        if (r.particleProgram) gl.deleteProgram(r.particleProgram);
        if (r.brightProgram) gl.deleteProgram(r.brightProgram);
        if (r.blurProgram) gl.deleteProgram(r.blurProgram);
        if (r.compositeProgram) gl.deleteProgram(r.compositeProgram);
        if (r.positionTexture) gl.deleteTexture(r.positionTexture);
        if (r.sceneFbo) {
          gl.deleteFramebuffer(r.sceneFbo.framebuffer);
          gl.deleteTexture(r.sceneFbo.texture);
        }
        if (r.brightFbo) {
          gl.deleteFramebuffer(r.brightFbo.framebuffer);
          gl.deleteTexture(r.brightFbo.texture);
        }
        if (r.blurFbo1) {
          gl.deleteFramebuffer(r.blurFbo1.framebuffer);
          gl.deleteTexture(r.blurFbo1.texture);
        }
        if (r.blurFbo2) {
          gl.deleteFramebuffer(r.blurFbo2.framebuffer);
          gl.deleteTexture(r.blurFbo2.texture);
        }
        if (pathTextureRef.current) {
          gl.deleteTexture(pathTextureRef.current);
          pathTextureRef.current = null;
        }
        glRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleClick = useCallback(() => {
    onOrbClick?.();
  }, [onOrbClick]);

  // Mouse interaction handlers
  const handleMouseMove = useCallback((e: MouseEvent | TouchEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const rect = canvas.getBoundingClientRect();
    let clientX: number, clientY: number;
    
    if ('touches' in e) {
      // Touch event
      if (e.touches.length === 0) return;
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      // Mouse event
      clientX = e.clientX;
      clientY = e.clientY;
    }
    
    // Convert to normalized canvas coordinates (0-1)
    // Store RAW browser coords: Y=0 at top, Y=1 at bottom
    // The SHADER will flip Y (1.0 - y) to convert to WebGL coords
    // This avoids double-flip confusion
    const x = (clientX - rect.left) / rect.width;
    const y = (clientY - rect.top) / rect.height;  // NO FLIP - shader handles it
    
    mousePosRef.current = { x, y };
    lastMouseMoveRef.current = performance.now();
    
    // Calculate distance from orb center (0.5, 0.5)
    const dx = x - 0.5;
    const dy = y - 0.5;
    const dist = Math.sqrt(dx * dx + dy * dy);
    mouseDistRef.current = dist;
    
    // Mouse is "active" if anywhere within the canvas
    const wasActive = mouseActiveRef.current;
    const withinBounds = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    
    // Start tracking delay timer on first mouse movement
    const now = performance.now();
    if (!wasActive && withinBounds) {
      mouseEnteredTimeRef.current = now;
      trackingStartedRef.current = false;
    }
    
    mouseActiveRef.current = withinBounds;
    
    // Debug logging (temporary) - Log 2% of moves
    if (Math.random() < 0.02) {
      // console.log(`🖱️ [${instanceIdRef.current}] Mouse: browser(${clientX.toFixed(0)}, ${clientY.toFixed(0)}) canvas(${rect.width.toFixed(0)}x${rect.height.toFixed(0)}) → normalized(${x.toFixed(3)}, ${y.toFixed(3)}) dist=${dist.toFixed(3)} active=${withinBounds} tracking=${trackingStartedRef.current}`);
    }
    
    // ========================================
    // PATH HISTORY MANAGEMENT (with tracking delay)
    // ========================================
    // Skip if tentacles are disabled
    if (!enableTentacles) return;
    
    // Only add to history after 1.5s delay has passed
    const timeSinceEnter = now - mouseEnteredTimeRef.current;
    if (timeSinceEnter >= TRACKING_DELAY) {
      trackingStartedRef.current = true;
    }
    
    // Add new position to path history when mouse is active AND tracking has started
    if (mouseActiveRef.current && trackingStartedRef.current) {
      const path = pathHistoryRef.current;
      const currentLength = pathLengthRef.current;
      
      // Only add point if it's different enough from the last one (avoid duplicates)
      const minDist = 0.01;  // Minimum distance between path points
      let shouldAdd = true;
      
      if (currentLength > 0) {
        const lastIdx = (currentLength - 1) * 2;
        const lastX = path[lastIdx];
        const lastY = path[lastIdx + 1];
        const pdx = x - lastX;
        const pdy = y - lastY;
        const pdist = Math.sqrt(pdx * pdx + pdy * pdy);
        shouldAdd = pdist >= minDist;
      }
      
      if (shouldAdd) {
        if (currentLength < PATH_LENGTH) {
          // Add to end of path
          const idx = currentLength * 2;
          path[idx] = x;
          path[idx + 1] = y;
          pathLengthRef.current = currentLength + 1;
        } else {
          // Path is full - shift everything down and add new point at end
          for (let i = 0; i < (PATH_LENGTH - 1) * 2; i++) {
            path[i] = path[i + 2];
          }
          path[(PATH_LENGTH - 1) * 2] = x;
          path[(PATH_LENGTH - 1) * 2 + 1] = y;
        }
      }
    } else if (wasActive && !mouseActiveRef.current) {
      // Mouse just left interaction area - keep path for retraction
      // Don't clear it immediately
    }
  }, [enableTentacles]);

  const handleMouseLeave = useCallback(() => {
    mouseActiveRef.current = false;
    // mouseInfluenceRef will decay smoothly in animation loop
  }, []);

  // Attach mouse event listeners
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    canvas.addEventListener('mousemove', handleMouseMove);
    canvas.addEventListener('touchmove', handleMouseMove, { passive: true });
    canvas.addEventListener('touchstart', handleMouseMove, { passive: true });
    canvas.addEventListener('mouseleave', handleMouseLeave);
    canvas.addEventListener('touchend', handleMouseLeave);
    canvas.addEventListener('touchcancel', handleMouseLeave);
    
    return () => {
      canvas.removeEventListener('mousemove', handleMouseMove);
      canvas.removeEventListener('touchmove', handleMouseMove);
      canvas.removeEventListener('touchstart', handleMouseMove);
      canvas.removeEventListener('mouseleave', handleMouseLeave);
      canvas.removeEventListener('touchend', handleMouseLeave);
      canvas.removeEventListener('touchcancel', handleMouseLeave);
    };
  }, [handleMouseMove, handleMouseLeave]);

  const canvasStyle = useMemo(() => ({
    width: canvasWidth,
    height: canvasHeight
  }), [canvasWidth, canvasHeight]);

  return (
    <div className="nim-orb-webgl">
      <div 
        ref={fallbackRef}
        className="nim-orb-webgl__fallback" 
        style={{ width: size, height: size }}
      >
        <div className="nim-orb-webgl__fallback-orb">
          <div className="nim-orb-webgl__fallback-inner" />
        </div>
        <p className="nim-orb-webgl__fallback-text">WebGL not supported</p>
      </div>
      
      <canvas
        ref={canvasRef}
        width={canvasWidth * window.devicePixelRatio}
        height={canvasHeight * window.devicePixelRatio}
        style={canvasStyle}
        onClick={handleClick}
        className="nim-orb-webgl__canvas"
      />
      
      <div ref={loadingRef} className="nim-orb-webgl__loading">
        <div className="nim-orb-webgl__loading-spinner" />
        <span>Initializing WebGL...</span>
      </div>
      
      {showFps && (
        <div className="nim-orb-webgl__fps">
          <span ref={fpsDisplayRef} className="fps-value good">60 FPS</span>
          <span className="particle-count">{actualParticleCount.toLocaleString()} particles</span>
        </div>
      )}
    </div>
  );
}

export const NimOrbWebGL = memo(NimOrbWebGLInner, (prevProps, nextProps) => {
  return (
    prevProps.state === nextProps.state &&
    prevProps.particleCount === nextProps.particleCount &&
    prevProps.size === nextProps.size &&
    prevProps.showFps === nextProps.showFps
  );
});

export default NimOrbWebGL;

import { useRef, useEffect, useCallback, useMemo } from 'react';
import './NimOrb.css';

type OrbState = 'idle' | 'thinking' | 'tool-use' | 'typing' | 'waiting' | 'error';

interface NimOrbProps {
  state?: OrbState;
  size?: number;
}

// Tentacle particle structure
interface TentacleParticle {
  x: number;
  y: number;
  opacity: number;
  size: number;
}

interface Tentacle {
  particles: TentacleParticle[];
  baseAngle: number;      // Original angle from orb center
  currentAngle: number;   // Current angle (for smooth rotation)
  extension: number;      // 0-1, how far extended
  targetExtension: number;
  wobblePhase: number;
  wobblePhase2: number;   // Secondary wobble for complexity
  speed: number;          // Individual speed multiplier
  length: number;         // Base length for this tentacle
}

// Tentacle colors - ethereal teal/cyan/purple
const TENTACLE_COLORS = ['#00C9A7', '#00D4FF', '#8B5CF6', '#00E5CC', '#7C3AED'];

// Cubic bezier interpolation for smoother curves
function cubicBezier(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

// Ease function for natural motion
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

// Attempt organic blob path generation using cubic bezier noise
function blobPath(cx: number, cy: number, r: number, points: number, wobble: number, seed: number): string {
  const angles: number[] = [];
  for (let i = 0; i < points; i++) angles.push((Math.PI * 2 * i) / points);

  const pts = angles.map((a, i) => {
    const noise = Math.sin(seed + i * 2.7) * wobble + Math.cos(seed * 0.7 + i * 1.3) * wobble * 0.6;
    const rr = r + noise;
    return { x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr };
  });

  // Closed smooth cubic bezier through points
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[(i - 1 + pts.length) % pts.length];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    const p3 = pts[(i + 2) % pts.length];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d + ' Z';
}

export function NimOrb({ state = 'idle', size = 200 }: NimOrbProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const rafRef = useRef<number>(0);
  const mouseRef = useRef({ x: 0, y: 0 });
  const currentOffsetRef = useRef({ x: 0, y: 0 });
  const timeRef = useRef(0);
  const lastFrameRef = useRef(0);
  const stateRef = useRef(state);
  const breathPhaseRef = useRef(0);
  const breathDurationRef = useRef(3.0);
  const errorFlashRef = useRef(0);

  stateRef.current = state;

  // Refs for SVG elements
  const outerPathRef = useRef<SVGPathElement>(null);
  const midPathRef = useRef<SVGPathElement>(null);
  const corePathRef = useRef<SVGPathElement>(null);
  const coreGlowRef = useRef<SVGPathElement>(null);
  const ringRef = useRef<SVGEllipseElement>(null);
  const ring2Ref = useRef<SVGEllipseElement>(null);
  const particlesRef = useRef<(SVGCircleElement | null)[]>([]);
  const turbRef = useRef<SVGFETurbulenceElement>(null);

  // DRAMATICALLY INCREASED: More tentacles, more particles, SCREEN SCALE
  const NUM_TENTACLES = 16;  // Lots of flowing tendrils like The Machine
  const PARTICLES_PER_TENTACLE = 24;  // More particles for smooth, long strands at scale
  
  const tentacleParticleRefs = useRef<(SVGCircleElement | null)[][]>(
    Array.from({ length: NUM_TENTACLES }, () => Array(PARTICLES_PER_TENTACLE).fill(null))
  );
  
  // Initialize tentacles with varied lengths and properties
  const tentaclesRef = useRef<Tentacle[]>(
    Array.from({ length: NUM_TENTACLES }, (_, i) => {
      const baseAngle = (i / NUM_TENTACLES) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
      // Vary tentacle lengths: some very long, some medium
      const lengthVariation = 0.6 + Math.random() * 0.8; // 0.6 to 1.4
      return {
        particles: Array.from({ length: PARTICLES_PER_TENTACLE }, (_, j) => ({
          x: 50, y: 50, opacity: 0, 
          size: 5.0 - (j / PARTICLES_PER_TENTACLE) * 4.0  // Larger particles for screen scale, taper from thick to thin
        })),
        baseAngle,
        currentAngle: baseAngle,
        extension: 0,
        targetExtension: 0,
        wobblePhase: Math.random() * Math.PI * 2,
        wobblePhase2: Math.random() * Math.PI * 2,
        speed: 0.6 + Math.random() * 0.8,
        length: lengthVariation
      };
    })
  );
  
  const cursorNearRef = useRef(false);

  const visualState = state === 'waiting' ? 'idle' : state;

  // Mouse tracking with larger detection area
  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    mouseRef.current = { x: e.clientX - cx, y: e.clientY - cy };
  }, []);

  // Unique filter IDs to avoid conflicts
  const filterId = useMemo(() => `orb-turb-${Math.random().toString(36).slice(2, 8)}`, []);
  const glowFilterId = useMemo(() => `orb-glow-${Math.random().toString(36).slice(2, 8)}`, []);
  const tentacleGlowId = useMemo(() => `tentacle-glow-${Math.random().toString(36).slice(2, 8)}`, []);
  const coreGradId = useMemo(() => `orb-core-grad-${Math.random().toString(36).slice(2, 8)}`, []);
  const midGradId = useMemo(() => `orb-mid-grad-${Math.random().toString(36).slice(2, 8)}`, []);
  const outerGradId = useMemo(() => `orb-outer-grad-${Math.random().toString(36).slice(2, 8)}`, []);

  useEffect(() => {
    document.addEventListener('mousemove', handleMouseMove, { passive: true });

    const animate = (timestamp: number) => {
      if (!lastFrameRef.current) lastFrameRef.current = timestamp;
      const dt = Math.min((timestamp - lastFrameRef.current) / 1000, 0.05);
      lastFrameRef.current = timestamp;
      timeRef.current += dt;
      const t = timeRef.current;
      const st = stateRef.current === 'waiting' ? 'idle' : stateRef.current;

      // ---- Mouse follow (eased) ----
      const dist = Math.sqrt(mouseRef.current.x ** 2 + mouseRef.current.y ** 2);
      const maxDist = 600;  // MASSIVE interaction area - tentacles respond from far away
      let targetX = 0, targetY = 0;
      if (dist < maxDist && dist > 0) {
        const strength = (1 - dist / maxDist) * 6;
        targetX = (mouseRef.current.x / dist) * strength;
        targetY = (mouseRef.current.y / dist) * strength;
      }
      currentOffsetRef.current.x += (targetX - currentOffsetRef.current.x) * 0.08;
      currentOffsetRef.current.y += (targetY - currentOffsetRef.current.y) * 0.08;

      if (containerRef.current) {
        containerRef.current.style.transform = `translate(${currentOffsetRef.current.x.toFixed(2)}px, ${currentOffsetRef.current.y.toFixed(2)}px)`;
      }

      // ---- Irregular breathing ----
      breathPhaseRef.current += dt / breathDurationRef.current;
      if (breathPhaseRef.current >= 1) {
        breathPhaseRef.current -= 1;
        // Vary next breath duration
        breathDurationRef.current = st === 'tool-use' ? 1.8 + Math.random() * 0.6
          : st === 'thinking' ? 3.5 + Math.random() * 1.0
          : 2.6 + Math.random() * 0.8;
      }
      const breathVal = Math.sin(breathPhaseRef.current * Math.PI * 2) * 0.5 + 0.5; // 0-1

      // ---- Error flash decay ----
      if (st === 'error' && errorFlashRef.current < 1) {
        errorFlashRef.current = Math.min(errorFlashRef.current + dt * 3, 1);
      } else if (st !== 'error' && errorFlashRef.current > 0) {
        errorFlashRef.current = Math.max(errorFlashRef.current - dt * 2, 0);
      }

      // ---- State-dependent params ----
      let outerWobble = 3.5, midWobble = 2.5, coreWobble = 1.2;
      let outerR = 40, midR = 28, coreR = 13;
      let outerSpeed = 0.4, midSpeed = 0.6, coreSpeed = 0.9;
      let ringOpacity = 0, ring2Opacity = 0;
      let particleOpacity = 0;
      let typingBob = 0;

      if (st === 'idle') {
        outerR = 38 + breathVal * 4;
        midR = 26 + breathVal * 3;
        coreR = 12 + breathVal * 2;
      } else if (st === 'thinking') {
        outerR = 35 + breathVal * 2;
        midR = 25 + breathVal * 2;
        coreR = 14 + breathVal * 1.5;
        outerWobble = 2.5;
        ringOpacity = 0.6;
        ring2Opacity = 0.4;
      } else if (st === 'tool-use') {
        outerR = 40 + breathVal * 6;
        midR = 28 + breathVal * 4;
        coreR = 13 + breathVal * 3;
        outerWobble = 5;
        midWobble = 3.5;
        outerSpeed = 0.7;
        midSpeed = 1.0;
        coreSpeed = 1.4;
        ringOpacity = 0.35;
        particleOpacity = 0.8;
      } else if (st === 'typing') {
        outerR = 37 + breathVal * 3;
        midR = 26 + breathVal * 2;
        coreR = 12 + breathVal * 1.5;
        typingBob = Math.sin(t * 4.5) * 1.8 + Math.sin(t * 3.1) * 0.8;
      } else if (st === 'error') {
        outerWobble = 6 + errorFlashRef.current * 4;
        midWobble = 4 + errorFlashRef.current * 3;
        outerR = 38 + breathVal * 3;
        midR = 26 + breathVal * 2;
        coreR = 12 + breathVal * 1.5;
      }

      const cx = 50, cy = 50 + typingBob;

      // ---- Update blob paths ----
      if (outerPathRef.current) {
        outerPathRef.current.setAttribute('d', blobPath(cx, cy, outerR, 8, outerWobble, t * outerSpeed));
      }
      if (midPathRef.current) {
        midPathRef.current.setAttribute('d', blobPath(cx, cy, midR, 7, midWobble, t * midSpeed + 10));
      }
      if (corePathRef.current) {
        corePathRef.current.setAttribute('d', blobPath(cx, cy, coreR, 6, coreWobble, t * coreSpeed + 20));
      }
      if (coreGlowRef.current) {
        coreGlowRef.current.setAttribute('d', blobPath(cx, cy, coreR + 3, 6, coreWobble * 1.3, t * coreSpeed + 20));
      }

      // ---- Orbital ring ----
      if (ringRef.current) {
        ringRef.current.style.opacity = String(ringOpacity);
        if (ringOpacity > 0) {
          const angle = t * 25;
          ringRef.current.setAttribute('transform', `rotate(${angle.toFixed(1)} 50 50)`);
        }
      }
      if (ring2Ref.current) {
        ring2Ref.current.style.opacity = String(ring2Opacity);
        if (ring2Opacity > 0) {
          const angle2 = -t * 18;
          ring2Ref.current.setAttribute('transform', `rotate(${angle2.toFixed(1)} 50 50)`);
        }
      }

      // ---- Particles ----
      particlesRef.current.forEach((p, i) => {
        if (!p) return;
        p.style.opacity = String(particleOpacity);
        if (particleOpacity > 0) {
          const a = t * (1.5 + i * 0.4) + i * Math.PI * 0.5;
          const pr = 38 + Math.sin(t * 0.8 + i) * 6;
          const px = 50 + Math.cos(a) * pr;
          const py = 50 + Math.sin(a) * pr;
          p.setAttribute('cx', px.toFixed(1));
          p.setAttribute('cy', py.toFixed(1));
        }
      });

      // ---- feTurbulence animation for organic feel ----
      if (turbRef.current) {
        const freq = 0.015 + Math.sin(t * 0.3) * 0.005;
        turbRef.current.setAttribute('baseFrequency', `${freq.toFixed(4)} ${(freq * 1.2).toFixed(4)}`);
        turbRef.current.setAttribute('seed', String(Math.floor(t * 2) % 100));
      }

      // ============================================
      // TENTACLES - DRAMATICALLY IMPROVED
      // ============================================
      
      const isCursorNear = dist < maxDist && dist > 10;
      cursorNearRef.current = isCursorNear;

      // Calculate cursor angle from orb center
      const cursorAngle = Math.atan2(mouseRef.current.y, mouseRef.current.x);
      // Distance factor for gradual extension (closer = more extended)
      const distanceFactor = isCursorNear ? easeOutCubic(1 - dist / maxDist) : 0;

      // DRAMATICALLY LARGER base tentacle length - SCREEN SCALE!
      // With viewBox 900 units wide and SVG 1200px, 1 unit ≈ 1.33px
      // To reach 400-500px from center, need ~300-375 units
      // But tentacles should extend UP TO 1/4 of screen (~500px), so go big!
      const BASE_TENTACLE_LENGTH = 450;  // Base length in SVG units - MASSIVE
      
      // State-dependent tentacle behavior
      let activeTentacles = NUM_TENTACLES;  // How many tentacles respond
      let extensionSpeed = 1.2;     // How fast tentacles extend
      let retractionSpeed = 0.8;    // How fast tentacles retract  
      let maxExtension = 1.0;       // Max reach (0-1)
      let wobbleAmount = 12;        // Perpendicular wobble amplitude
      let wobbleSpeed = 0.8;        // Wobble frequency
      let flowSpeed = 0.5;          // How fast the "underwater" flow is
      let baseIdleWobble = 6;       // Idle state ambient movement

      if (st === 'idle') {
        activeTentacles = NUM_TENTACLES;
        extensionSpeed = 1.0;
        retractionSpeed = 0.6;
        maxExtension = 0.95;      // Can reach almost full length
        wobbleAmount = 35;        // DRAMATIC wobble at screen scale
        wobbleSpeed = 0.5;
        flowSpeed = 0.35;
        baseIdleWobble = 20;
      } else if (st === 'thinking') {
        activeTentacles = Math.floor(NUM_TENTACLES * 0.75);
        extensionSpeed = 0.6;
        retractionSpeed = 0.4;
        maxExtension = 0.6;
        wobbleAmount = 45;        // More contemplative swaying - DRAMATIC
        wobbleSpeed = 0.35;
        flowSpeed = 0.25;
        baseIdleWobble = 25;
      } else if (st === 'tool-use') {
        activeTentacles = NUM_TENTACLES;
        extensionSpeed = 2.5;     // Quick, curious reaching
        retractionSpeed = 1.2;
        maxExtension = 1.0;       // FULL extension when working!
        wobbleAmount = 20;        // More direct but still visible
        wobbleSpeed = 1.2;
        flowSpeed = 0.8;
        baseIdleWobble = 12;
      } else if (st === 'typing') {
        activeTentacles = Math.floor(NUM_TENTACLES * 0.7);
        extensionSpeed = 1.5;
        retractionSpeed = 1.0;
        maxExtension = 0.75;
        wobbleAmount = 25;
        wobbleSpeed = 1.8;        // Rhythmic
        flowSpeed = 0.6;
        baseIdleWobble = 15;
      } else if (st === 'error') {
        activeTentacles = Math.floor(NUM_TENTACLES * 0.5);
        extensionSpeed = 0.8;
        retractionSpeed = 1.5;    // Quick retraction
        maxExtension = 0.5;
        wobbleAmount = 55;        // Agitated - VERY dramatic!
        wobbleSpeed = 2.5;
        flowSpeed = 1.0;
        baseIdleWobble = 35;
      }

      // Update each tentacle
      tentaclesRef.current.forEach((tentacle, tIdx) => {
        const isActiveTentacle = tIdx < activeTentacles;
        
        // Calculate angle difference to cursor
        let angleToCursor = cursorAngle - tentacle.baseAngle;
        while (angleToCursor > Math.PI) angleToCursor -= Math.PI * 2;
        while (angleToCursor < -Math.PI) angleToCursor += Math.PI * 2;
        
        // Tentacles closer to cursor direction extend more
        const angleProximity = Math.cos(angleToCursor);  // 1 when facing cursor, -1 when opposite
        const reachFactor = Math.max(0, angleProximity * 0.7 + 0.3);  // 0.3-1.0
        
        // Calculate target angle - lazy drift toward cursor when near
        let targetAngle = tentacle.baseAngle;
        if (isCursorNear && isActiveTentacle) {
          // Tentacles lazily lean toward cursor
          const leanStrength = 0.4 * distanceFactor * reachFactor;
          targetAngle = tentacle.baseAngle + angleToCursor * leanStrength;
        }
        
        // Smoothly rotate tentacle toward target angle
        let currentAngleDiff = targetAngle - tentacle.currentAngle;
        while (currentAngleDiff > Math.PI) currentAngleDiff -= Math.PI * 2;
        while (currentAngleDiff < -Math.PI) currentAngleDiff += Math.PI * 2;
        tentacle.currentAngle += currentAngleDiff * 0.03 * tentacle.speed;

        // Update wobble phases - slow, organic movement
        tentacle.wobblePhase += dt * wobbleSpeed * tentacle.speed;
        tentacle.wobblePhase2 += dt * wobbleSpeed * 0.7 * tentacle.speed;

        // Set target extension based on cursor proximity and angle
        if (isCursorNear && isActiveTentacle) {
          tentacle.targetExtension = maxExtension * distanceFactor * reachFactor;
        } else {
          // Ambient idle extension - tentacles ALWAYS VISIBLE, gently floating
          // Increased from 0.15-0.25 to 0.35-0.55 so they're always prominent
          const idleExtension = 0.35 + 0.2 * Math.sin(t * flowSpeed + tIdx * 0.7);
          tentacle.targetExtension = idleExtension;
        }

        // Smoothly move toward target extension
        const speed = tentacle.extension < tentacle.targetExtension ? extensionSpeed : retractionSpeed;
        tentacle.extension += (tentacle.targetExtension - tentacle.extension) * speed * dt;
        tentacle.extension = Math.max(0, Math.min(1, tentacle.extension));

        // Calculate the full tentacle length for this tentacle
        const fullLength = BASE_TENTACLE_LENGTH * tentacle.length * tentacle.extension;
        
        // Orb edge - start point
        const orbRadius = outerR * 0.45;  // Slightly inside orb edge
        const startX = cx + Math.cos(tentacle.currentAngle) * orbRadius;
        const startY = cy + Math.sin(tentacle.currentAngle) * orbRadius;
        
        // End point - far out!
        const endX = cx + Math.cos(tentacle.currentAngle) * (orbRadius + fullLength);
        const endY = cy + Math.sin(tentacle.currentAngle) * (orbRadius + fullLength);
        
        // Control points for organic cubic bezier curve
        // Multiple wobbles create "underwater hair" effect
        const perpAngle = tentacle.currentAngle + Math.PI / 2;
        
        // Primary wobble - big, slow waves
        const wobble1 = Math.sin(tentacle.wobblePhase) * wobbleAmount * tentacle.extension;
        // Secondary wobble - smaller, faster ripples
        const wobble2 = Math.sin(tentacle.wobblePhase2 * 1.7 + tIdx) * wobbleAmount * 0.4 * tentacle.extension;
        // Ambient flow - makes it look like floating in fluid
        const flowWobble = Math.sin(t * flowSpeed + tentacle.baseAngle * 2) * baseIdleWobble;
        
        const totalWobble1 = wobble1 + flowWobble;
        const totalWobble2 = wobble2 - flowWobble * 0.5;
        
        // Two control points for cubic bezier - creates S-curve
        const ctrl1Dist = fullLength * 0.33;
        const ctrl2Dist = fullLength * 0.66;
        
        const ctrl1X = cx + Math.cos(tentacle.currentAngle) * (orbRadius + ctrl1Dist) + Math.cos(perpAngle) * totalWobble1;
        const ctrl1Y = cy + Math.sin(tentacle.currentAngle) * (orbRadius + ctrl1Dist) + Math.sin(perpAngle) * totalWobble1;
        
        const ctrl2X = cx + Math.cos(tentacle.currentAngle) * (orbRadius + ctrl2Dist) + Math.cos(perpAngle) * totalWobble2;
        const ctrl2Y = cy + Math.sin(tentacle.currentAngle) * (orbRadius + ctrl2Dist) + Math.sin(perpAngle) * totalWobble2;

        // Position particles along the cubic bezier curve
        tentacle.particles.forEach((particle, pIdx) => {
          // Progress along the curve (0 = at orb, 1 = at tip)
          const progress = pIdx / (PARTICLES_PER_TENTACLE - 1);
          
          // Cubic bezier for smooth S-curve
          particle.x = cubicBezier(progress, startX, ctrl1X, ctrl2X, endX);
          particle.y = cubicBezier(progress, startY, ctrl1Y, ctrl2Y, endY);
          
          // Opacity: bright at base, fading toward tip
          // Also fade based on extension level - MORE VISIBLE at screen scale
          const baseFade = 1 - progress * 0.7;  // 1.0 → 0.3 along length (less fade)
          const extensionFade = 0.5 + tentacle.extension * 0.5;  // Always at least 50% visible
          
          // Typing state: add rhythmic pulse traveling along tentacle
          let pulseMultiplier = 1;
          if (st === 'typing') {
            const pulsePhase = t * 6 - progress * 2;
            pulseMultiplier = 0.6 + 0.4 * Math.sin(pulsePhase);
          }
          
          // Tool-use: bright, eager particles
          if (st === 'tool-use') {
            pulseMultiplier = 0.8 + 0.2 * Math.sin(t * 4 + pIdx * 0.3);
          }
          
          particle.opacity = baseFade * extensionFade * pulseMultiplier;
          
          // Size: larger at base, tiny at tip (creates wispy effect) - SCALED UP for visibility
          const baseSize = 6.0 - progress * 5.0;  // 6.0 → 1.0 - much larger for screen scale
          particle.size = Math.max(0.8, baseSize * (0.6 + 0.4 * tentacle.extension));
        });

        // Update DOM refs for this tentacle's particles
        tentacle.particles.forEach((particle, pIdx) => {
          const el = tentacleParticleRefs.current[tIdx]?.[pIdx];
          if (el) {
            el.setAttribute('cx', particle.x.toFixed(2));
            el.setAttribute('cy', particle.y.toFixed(2));
            el.setAttribute('r', particle.size.toFixed(2));
            el.style.opacity = String(Math.max(0, particle.opacity).toFixed(3));
          }
        });
      });

      rafRef.current = requestAnimationFrame(animate);
    };

    rafRef.current = requestAnimationFrame(animate);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      cancelAnimationFrame(rafRef.current);
    };
  }, [handleMouseMove]);

  // Track error state entry
  useEffect(() => {
    if (visualState === 'error') {
      errorFlashRef.current = 0;
    }
  }, [visualState]);

  return (
    <div
      ref={containerRef}
      className={`nim-orb-v2 nim-orb-v2--${visualState}`}
      style={{ width: size, height: size }}
    >
      <svg
        ref={svgRef}
        viewBox="-400 -400 900 900"
        className="nim-orb-v2__svg"
        style={{ overflow: 'visible' }}
      >
        <defs>
          {/* Organic distortion filter */}
          <filter id={filterId} x="-20%" y="-20%" width="140%" height="140%">
            <feTurbulence
              ref={turbRef}
              type="fractalNoise"
              baseFrequency="0.015 0.018"
              numOctaves={3}
              seed={1}
              result="turb"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="turb"
              scale={4}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>

          {/* Soft glow filter */}
          <filter id={glowFilterId} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="6" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>

          {/* Tentacle particle glow filter - enhanced for visibility at SCREEN SCALE */}
          <filter id={tentacleGlowId} x="-500%" y="-500%" width="1100%" height="1100%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>

          {/* Outer layer gradient - purple tinted */}
          <radialGradient id={outerGradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#00C9A7" stopOpacity={0.25} />
            <stop offset="50%" stopColor="#00D4FF" stopOpacity={0.15} />
            <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0.05} />
          </radialGradient>

          {/* Mid layer gradient - cyan */}
          <radialGradient id={midGradId} cx="45%" cy="42%" r="50%">
            <stop offset="0%" stopColor="#00D4FF" stopOpacity={0.6} />
            <stop offset="60%" stopColor="#00C9A7" stopOpacity={0.4} />
            <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0.15} />
          </radialGradient>

          {/* Core gradient - white to teal */}
          <radialGradient id={coreGradId} cx="42%" cy="38%" r="55%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0.95} />
            <stop offset="40%" stopColor="#e0fffa" stopOpacity={0.9} />
            <stop offset="80%" stopColor="#00C9A7" stopOpacity={0.85} />
            <stop offset="100%" stopColor="#00D4FF" stopOpacity={0.6} />
          </radialGradient>
        </defs>

        {/* Tentacle particles - BEHIND the orb for depth, with glow */}
        <g className="nim-orb-v2__tentacles" filter={`url(#${tentacleGlowId})`} style={{ pointerEvents: 'none' }}>
          {tentaclesRef.current.map((tentacle, tIdx) => (
            <g key={`tentacle-${tIdx}`}>
              {tentacle.particles.map((particle, pIdx) => (
                <circle
                  key={`t${tIdx}-p${pIdx}`}
                  ref={el => { 
                    if (tentacleParticleRefs.current[tIdx]) {
                      tentacleParticleRefs.current[tIdx][pIdx] = el;
                    }
                  }}
                  cx={50}
                  cy={50}
                  r={particle.size}
                  fill={TENTACLE_COLORS[tIdx % TENTACLE_COLORS.length]}
                  opacity={0}
                  className="nim-orb-v2__tentacle-particle"
                />
              ))}
            </g>
          ))}
        </g>

        <g filter={`url(#${filterId})`}>
          {/* Outer aura layer */}
          <path
            ref={outerPathRef}
            d="M50 10 Q90 50 50 90 Q10 50 50 10 Z"
            fill={`url(#${outerGradId})`}
            className="nim-orb-v2__outer"
          />

          {/* Mid translucent layer */}
          <path
            ref={midPathRef}
            d="M50 22 Q78 50 50 78 Q22 50 50 22 Z"
            fill={`url(#${midGradId})`}
            className="nim-orb-v2__mid"
          />

          {/* Core glow (slightly larger, blurred) */}
          <path
            ref={coreGlowRef}
            d="M50 37 Q63 50 50 63 Q37 50 50 37 Z"
            fill="#00C9A7"
            opacity={0.3}
            filter={`url(#${glowFilterId})`}
            className="nim-orb-v2__core-glow"
          />

          {/* Inner core - bright point */}
          <path
            ref={corePathRef}
            d="M50 37 Q63 50 50 63 Q37 50 50 37 Z"
            fill={`url(#${coreGradId})`}
            className="nim-orb-v2__core"
          />
        </g>

        {/* Orbital rings */}
        <ellipse
          ref={ringRef}
          cx={50} cy={50} rx={36} ry={12}
          fill="none"
          stroke="#00C9A7"
          strokeWidth={0.8}
          strokeDasharray="6 10"
          opacity={0}
          className="nim-orb-v2__ring"
        />
        <ellipse
          ref={ring2Ref}
          cx={50} cy={50} rx={32} ry={9}
          fill="none"
          stroke="#8B5CF6"
          strokeWidth={0.6}
          strokeDasharray="4 8"
          opacity={0}
          className="nim-orb-v2__ring"
        />

        {/* Particles */}
        {[0, 1, 2, 3, 4].map(i => (
          <circle
            key={i}
            ref={el => { particlesRef.current[i] = el; }}
            r={1.5 + Math.random() * 0.8}
            cx={50} cy={50}
            fill={i % 2 === 0 ? '#00D4FF' : '#8B5CF6'}
            opacity={0}
            className="nim-orb-v2__particle"
          />
        ))}
      </svg>
    </div>
  );
}

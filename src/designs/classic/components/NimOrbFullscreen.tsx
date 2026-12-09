import { useRef, useEffect, useCallback, useMemo } from 'react';
import './NimOrbFullscreen.css';

type OrbState = 'idle' | 'thinking' | 'tool-use' | 'typing' | 'waiting' | 'error';

interface NimOrbFullscreenProps {
  state?: OrbState;
  onOrbClick?: () => void;
}

// ============================================
// PHYSICS: Verlet Integration for Tentacles
// Superior to Euler - more stable, natural motion
// ============================================
interface VerletPoint {
  x: number;
  y: number;
  oldX: number;
  oldY: number;
  pinned: boolean;
}

interface VerletStick {
  p1: number;
  p2: number;
  length: number;
}

// ============================================
// Spring Physics for smooth cursor following
// ============================================
class Spring {
  velocity = 0;
  constructor(public stiffness: number = 0.08, public damping: number = 0.85) {}
  
  update(current: number, target: number): number {
    const force = (target - current) * this.stiffness;
    this.velocity += force;
    this.velocity *= this.damping;
    return current + this.velocity;
  }
}

// ============================================
// Simplex Noise for organic movement
// ============================================
class SimplexNoise {
  private perm: Uint8Array;
  private grad3 = [
    [1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],
    [1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],
    [0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]
  ];
  
  constructor(seed = Math.random() * 65536) {
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    
    // Shuffle with seed
    let n = seed;
    for (let i = 255; i > 0; i--) {
      n = (n * 16807) % 2147483647;
      const j = n % (i + 1);
      [p[i], p[j]] = [p[j], p[i]];
    }
    
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }
  
  private dot(g: number[], x: number, y: number): number {
    return g[0] * x + g[1] * y;
  }
  
  noise2D(x: number, y: number): number {
    const F2 = 0.5 * (Math.sqrt(3) - 1);
    const G2 = (3 - Math.sqrt(3)) / 6;
    
    const s = (x + y) * F2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    
    const t = (i + j) * G2;
    const X0 = i - t;
    const Y0 = j - t;
    const x0 = x - X0;
    const y0 = y - Y0;
    
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;
    
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    
    const ii = i & 255;
    const jj = j & 255;
    
    const gi0 = this.perm[ii + this.perm[jj]] % 12;
    const gi1 = this.perm[ii + i1 + this.perm[jj + j1]] % 12;
    const gi2 = this.perm[ii + 1 + this.perm[jj + 1]] % 12;
    
    let n0 = 0, n1 = 0, n2 = 0;
    
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      t0 *= t0;
      n0 = t0 * t0 * this.dot(this.grad3[gi0], x0, y0);
    }
    
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      t1 *= t1;
      n1 = t1 * t1 * this.dot(this.grad3[gi1], x1, y1);
    }
    
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      t2 *= t2;
      n2 = t2 * t2 * this.dot(this.grad3[gi2], x2, y2);
    }
    
    return 70 * (n0 + n1 + n2);
  }
  
  // Curl noise for fluid-like particle motion
  curl2D(x: number, y: number, eps = 0.0001): { x: number; y: number } {
    const dx = (this.noise2D(x + eps, y) - this.noise2D(x - eps, y)) / (2 * eps);
    const dy = (this.noise2D(x, y + eps) - this.noise2D(x, y - eps)) / (2 * eps);
    return { x: -dy, y: dx };
  }
}

// ============================================
// Smoothstep for anti-aliased transitions
// ============================================
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Ease function for natural motion
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

// Cubic bezier interpolation
function cubicBezier(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

// Blob path generation
function blobPath(cx: number, cy: number, r: number, points: number, wobble: number, seed: number): string {
  const angles: number[] = [];
  for (let i = 0; i < points; i++) angles.push((Math.PI * 2 * i) / points);

  const pts = angles.map((a, i) => {
    const noise = Math.sin(seed + i * 2.7) * wobble + Math.cos(seed * 0.7 + i * 1.3) * wobble * 0.6;
    const rr = r + noise;
    return { x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr };
  });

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

// Tentacle colors - ethereal palette
const TENTACLE_COLORS = ['#00C9A7', '#00D4FF', '#8B5CF6', '#00E5CC', '#7C3AED', '#06B6D4', '#A78BFA'];

// ============================================
// BACKGROUND PARTICLE for ambient effect
// ============================================
interface AmbientParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  opacity: number;
  color: string;
  noiseOffsetX: number;
  noiseOffsetY: number;
}

export function NimOrbFullscreen({ state = 'idle', onOrbClick }: NimOrbFullscreenProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const rafRef = useRef<number>(0);
  const mouseRef = useRef({ x: 0, y: 0, active: false });
  const springX = useRef(new Spring(0.06, 0.82));
  const springY = useRef(new Spring(0.06, 0.82));
  const currentPosRef = useRef({ x: 0, y: 0 });
  const timeRef = useRef(0);
  const lastFrameRef = useRef(0);
  const stateRef = useRef(state);
  const breathPhaseRef = useRef(0);
  const breathDurationRef = useRef(3.5);
  const errorFlashRef = useRef(0);
  const noiseRef = useRef(new SimplexNoise());
  
  // Device motion for mobile tilt
  const deviceTiltRef = useRef({ beta: 0, gamma: 0 });
  const hasDeviceMotionRef = useRef(false);

  stateRef.current = state;

  // SVG element refs
  const outerPathRef = useRef<SVGPathElement>(null);
  const midPathRef = useRef<SVGPathElement>(null);
  const corePathRef = useRef<SVGPathElement>(null);
  const coreGlowRef = useRef<SVGPathElement>(null);
  const turbRef = useRef<SVGFETurbulenceElement>(null);

  // Enhanced tentacles config
  const NUM_TENTACLES = 12;
  const PARTICLES_PER_TENTACLE = 16;
  
  const tentacleParticleRefs = useRef<(SVGCircleElement | null)[][]>(
    Array.from({ length: NUM_TENTACLES }, () => Array(PARTICLES_PER_TENTACLE).fill(null))
  );

  // Initialize tentacles with Verlet physics
  const tentaclesRef = useRef(
    Array.from({ length: NUM_TENTACLES }, (_, i) => {
      const baseAngle = (i / NUM_TENTACLES) * Math.PI * 2 + (Math.random() - 0.5) * 0.2;
      const lengthVariation = 0.5 + Math.random() * 0.8;
      return {
        particles: Array.from({ length: PARTICLES_PER_TENTACLE }, (_, j) => ({
          x: 50, y: 50, opacity: 0,
          size: 8.0 - (j / PARTICLES_PER_TENTACLE) * 7.0
        })),
        baseAngle,
        currentAngle: baseAngle,
        extension: 0,
        targetExtension: 0,
        wobblePhase: Math.random() * Math.PI * 2,
        wobblePhase2: Math.random() * Math.PI * 2,
        speed: 0.5 + Math.random() * 0.7,
        length: lengthVariation,
        // Verlet points for this tentacle
        verletPoints: [] as VerletPoint[],
        verletSticks: [] as VerletStick[]
      };
    })
  );

  // Ambient background particles
  const ambientParticlesRef = useRef<AmbientParticle[]>([]);
  const NUM_AMBIENT_PARTICLES = 40;

  // Initialize ambient particles
  useEffect(() => {
    ambientParticlesRef.current = Array.from({ length: NUM_AMBIENT_PARTICLES }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      vx: (Math.random() - 0.5) * 0.3,
      vy: (Math.random() - 0.5) * 0.3,
      size: 1 + Math.random() * 3,
      opacity: 0.1 + Math.random() * 0.3,
      color: TENTACLE_COLORS[Math.floor(Math.random() * TENTACLE_COLORS.length)],
      noiseOffsetX: Math.random() * 1000,
      noiseOffsetY: Math.random() * 1000
    }));
  }, []);

  // Unique filter IDs
  const filterId = useMemo(() => `orb-fs-turb-${Math.random().toString(36).slice(2, 8)}`, []);
  const glowFilterId = useMemo(() => `orb-fs-glow-${Math.random().toString(36).slice(2, 8)}`, []);
  const tentacleGlowId = useMemo(() => `tentacle-fs-glow-${Math.random().toString(36).slice(2, 8)}`, []);
  const coreGradId = useMemo(() => `orb-fs-core-grad-${Math.random().toString(36).slice(2, 8)}`, []);
  const midGradId = useMemo(() => `orb-fs-mid-grad-${Math.random().toString(36).slice(2, 8)}`, []);
  const outerGradId = useMemo(() => `orb-fs-outer-grad-${Math.random().toString(36).slice(2, 8)}`, []);

  // Mouse tracking with spring physics
  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    mouseRef.current = { 
      x: e.clientX - cx, 
      y: e.clientY - cy,
      active: true
    };
  }, []);

  const handleMouseLeave = useCallback(() => {
    mouseRef.current.active = false;
  }, []);

  // Device orientation for mobile (iOS 13+ needs permission)
  const requestDeviceMotion = useCallback(async () => {
    if (typeof DeviceOrientationEvent !== 'undefined' && 
        typeof (DeviceOrientationEvent as any).requestPermission === 'function') {
      try {
        const permission = await (DeviceOrientationEvent as any).requestPermission();
        if (permission === 'granted') {
          hasDeviceMotionRef.current = true;
        }
      } catch (e) {
        console.log('Device orientation permission denied');
      }
    } else if (window.DeviceOrientationEvent) {
      hasDeviceMotionRef.current = true;
    }
  }, []);

  const handleDeviceOrientation = useCallback((e: DeviceOrientationEvent) => {
    if (!hasDeviceMotionRef.current) return;
    deviceTiltRef.current = {
      beta: (e.beta || 0) * 0.01,   // Front/back tilt
      gamma: (e.gamma || 0) * 0.01  // Left/right tilt
    };
  }, []);

  useEffect(() => {
    document.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('deviceorientation', handleDeviceOrientation);
    
    // Request device motion on first user interaction
    const handleFirstInteraction = () => {
      requestDeviceMotion();
      document.removeEventListener('click', handleFirstInteraction);
      document.removeEventListener('touchstart', handleFirstInteraction);
    };
    document.addEventListener('click', handleFirstInteraction, { once: true });
    document.addEventListener('touchstart', handleFirstInteraction, { once: true });

    // Animation loop using performance timing - capped at 30fps for performance
    const TARGET_FPS = 30;
    const FRAME_INTERVAL = 1000 / TARGET_FPS;
    
    const animate = (timestamp: number) => {
      if (!lastFrameRef.current) lastFrameRef.current = timestamp;
      const elapsed = timestamp - lastFrameRef.current;
      
      // Skip frame if not enough time has passed (30fps cap)
      if (elapsed < FRAME_INTERVAL) {
        rafRef.current = requestAnimationFrame(animate);
        return;
      }
      
      const dt = Math.min(elapsed / 1000, 0.05);
      lastFrameRef.current = timestamp;
      timeRef.current += dt;
      const t = timeRef.current;
      const st = stateRef.current === 'waiting' ? 'idle' : stateRef.current;
      const noise = noiseRef.current;

      // ---- Spring-based cursor following ----
      const dist = Math.sqrt(mouseRef.current.x ** 2 + mouseRef.current.y ** 2);
      const maxDist = 800;
      let targetX = 0, targetY = 0;
      
      // Include device tilt in movement
      targetX += deviceTiltRef.current.gamma * 20;
      targetY += deviceTiltRef.current.beta * 20;
      
      if (mouseRef.current.active && dist < maxDist && dist > 0) {
        const strength = (1 - dist / maxDist) * 12;
        targetX += (mouseRef.current.x / dist) * strength;
        targetY += (mouseRef.current.y / dist) * strength;
      }
      
      currentPosRef.current.x = springX.current.update(currentPosRef.current.x, targetX);
      currentPosRef.current.y = springY.current.update(currentPosRef.current.y, targetY);

      if (containerRef.current) {
        containerRef.current.style.transform = `translate(${currentPosRef.current.x.toFixed(2)}px, ${currentPosRef.current.y.toFixed(2)}px)`;
      }

      // ---- Organic breathing ----
      breathPhaseRef.current += dt / breathDurationRef.current;
      if (breathPhaseRef.current >= 1) {
        breathPhaseRef.current -= 1;
        breathDurationRef.current = st === 'tool-use' ? 2.0 + Math.random() * 0.5
          : st === 'thinking' ? 4.0 + Math.random() * 1.0
          : 3.0 + Math.random() * 1.0;
      }
      const breathVal = Math.sin(breathPhaseRef.current * Math.PI * 2) * 0.5 + 0.5;

      // ---- Error flash ----
      if (st === 'error' && errorFlashRef.current < 1) {
        errorFlashRef.current = Math.min(errorFlashRef.current + dt * 3, 1);
      } else if (st !== 'error' && errorFlashRef.current > 0) {
        errorFlashRef.current = Math.max(errorFlashRef.current - dt * 2, 0);
      }

      // ---- State-dependent params ----
      let outerWobble = 5, midWobble = 3.5, coreWobble = 1.8;
      let outerR = 45, midR = 32, coreR = 16;
      let outerSpeed = 0.35, midSpeed = 0.5, coreSpeed = 0.8;
      let typingBob = 0;

      if (st === 'idle') {
        outerR = 43 + breathVal * 6;
        midR = 30 + breathVal * 4;
        coreR = 15 + breathVal * 3;
      } else if (st === 'thinking') {
        outerR = 40 + breathVal * 3;
        midR = 28 + breathVal * 3;
        coreR = 16 + breathVal * 2;
        outerWobble = 3.5;
      } else if (st === 'tool-use') {
        outerR = 45 + breathVal * 8;
        midR = 32 + breathVal * 5;
        coreR = 16 + breathVal * 4;
        outerWobble = 7;
        midWobble = 5;
        outerSpeed = 0.6;
        midSpeed = 0.9;
        coreSpeed = 1.3;
      } else if (st === 'typing') {
        outerR = 42 + breathVal * 4;
        midR = 29 + breathVal * 3;
        coreR = 14 + breathVal * 2;
        typingBob = Math.sin(t * 5) * 2.5 + Math.sin(t * 3.3) * 1.0;
      } else if (st === 'error') {
        outerWobble = 8 + errorFlashRef.current * 5;
        midWobble = 5 + errorFlashRef.current * 4;
        outerR = 43 + breathVal * 4;
        midR = 30 + breathVal * 3;
        coreR = 15 + breathVal * 2;
      }

      const cx = 50, cy = 50 + typingBob;

      // ---- Update blob paths ----
      if (outerPathRef.current) {
        outerPathRef.current.setAttribute('d', blobPath(cx, cy, outerR, 10, outerWobble, t * outerSpeed));
      }
      if (midPathRef.current) {
        midPathRef.current.setAttribute('d', blobPath(cx, cy, midR, 9, midWobble, t * midSpeed + 10));
      }
      if (corePathRef.current) {
        corePathRef.current.setAttribute('d', blobPath(cx, cy, coreR, 8, coreWobble, t * coreSpeed + 20));
      }
      if (coreGlowRef.current) {
        coreGlowRef.current.setAttribute('d', blobPath(cx, cy, coreR + 4, 8, coreWobble * 1.4, t * coreSpeed + 20));
      }

      // ---- feTurbulence animation ----
      if (turbRef.current) {
        const freq = 0.012 + Math.sin(t * 0.25) * 0.004;
        turbRef.current.setAttribute('baseFrequency', `${freq.toFixed(4)} ${(freq * 1.15).toFixed(4)}`);
        turbRef.current.setAttribute('seed', String(Math.floor(t * 1.5) % 100));
      }

      // ============================================
      // TENTACLES with enhanced physics
      // ============================================
      const isCursorNear = mouseRef.current.active && dist < maxDist && dist > 10;
      const cursorAngle = Math.atan2(mouseRef.current.y, mouseRef.current.x);
      const distanceFactor = isCursorNear ? easeOutCubic(1 - dist / maxDist) : 0;
      const BASE_TENTACLE_LENGTH = 550;

      // State-dependent tentacle behavior
      let extensionSpeed = 1.4;
      let retractionSpeed = 0.9;
      let maxExtension = 1.0;
      let wobbleAmount = 18;
      let wobbleSpeed = 0.7;
      let flowSpeed = 0.4;
      let baseIdleWobble = 12;

      if (st === 'idle') {
        extensionSpeed = 1.2;
        retractionSpeed = 0.7;
        maxExtension = 0.95;
        wobbleAmount = 50;
        wobbleSpeed = 0.45;
        flowSpeed = 0.3;
        baseIdleWobble = 28;
      } else if (st === 'thinking') {
        extensionSpeed = 0.7;
        retractionSpeed = 0.5;
        maxExtension = 0.7;
        wobbleAmount = 65;
        wobbleSpeed = 0.3;
        flowSpeed = 0.2;
        baseIdleWobble = 35;
      } else if (st === 'tool-use') {
        extensionSpeed = 2.8;
        retractionSpeed = 1.4;
        maxExtension = 1.0;
        wobbleAmount = 30;
        wobbleSpeed = 1.0;
        flowSpeed = 0.7;
        baseIdleWobble = 18;
      } else if (st === 'typing') {
        extensionSpeed = 1.6;
        retractionSpeed = 1.1;
        maxExtension = 0.8;
        wobbleAmount = 35;
        wobbleSpeed = 1.5;
        flowSpeed = 0.55;
        baseIdleWobble = 20;
      } else if (st === 'error') {
        extensionSpeed = 0.9;
        retractionSpeed = 1.8;
        maxExtension = 0.55;
        wobbleAmount = 75;
        wobbleSpeed = 2.2;
        flowSpeed = 0.9;
        baseIdleWobble = 45;
      }

      // Update each tentacle
      tentaclesRef.current.forEach((tentacle, tIdx) => {
        let angleToCursor = cursorAngle - tentacle.baseAngle;
        while (angleToCursor > Math.PI) angleToCursor -= Math.PI * 2;
        while (angleToCursor < -Math.PI) angleToCursor += Math.PI * 2;
        
        const angleProximity = Math.cos(angleToCursor);
        const reachFactor = Math.max(0, angleProximity * 0.7 + 0.3);
        
        let targetAngle = tentacle.baseAngle;
        if (isCursorNear) {
          const leanStrength = 0.5 * distanceFactor * reachFactor;
          targetAngle = tentacle.baseAngle + angleToCursor * leanStrength;
        }
        
        // Add curl noise to angle for organic drift
        const curlAngle = noise.noise2D(tIdx * 0.5, t * 0.1) * 0.15;
        targetAngle += curlAngle;
        
        let currentAngleDiff = targetAngle - tentacle.currentAngle;
        while (currentAngleDiff > Math.PI) currentAngleDiff -= Math.PI * 2;
        while (currentAngleDiff < -Math.PI) currentAngleDiff += Math.PI * 2;
        tentacle.currentAngle += currentAngleDiff * 0.04 * tentacle.speed;

        tentacle.wobblePhase += dt * wobbleSpeed * tentacle.speed;
        tentacle.wobblePhase2 += dt * wobbleSpeed * 0.65 * tentacle.speed;

        if (isCursorNear) {
          tentacle.targetExtension = maxExtension * distanceFactor * reachFactor;
        } else {
          const idleExtension = 0.4 + 0.25 * Math.sin(t * flowSpeed + tIdx * 0.8);
          tentacle.targetExtension = idleExtension;
        }

        const speed = tentacle.extension < tentacle.targetExtension ? extensionSpeed : retractionSpeed;
        tentacle.extension += (tentacle.targetExtension - tentacle.extension) * speed * dt;
        tentacle.extension = Math.max(0, Math.min(1, tentacle.extension));

        const fullLength = BASE_TENTACLE_LENGTH * tentacle.length * tentacle.extension;
        const orbRadius = outerR * 0.42;
        const startX = cx + Math.cos(tentacle.currentAngle) * orbRadius;
        const startY = cy + Math.sin(tentacle.currentAngle) * orbRadius;
        const endX = cx + Math.cos(tentacle.currentAngle) * (orbRadius + fullLength);
        const endY = cy + Math.sin(tentacle.currentAngle) * (orbRadius + fullLength);
        
        const perpAngle = tentacle.currentAngle + Math.PI / 2;
        
        // Multiple noise layers for organic wobble
        const wobble1 = Math.sin(tentacle.wobblePhase) * wobbleAmount * tentacle.extension;
        const wobble2 = Math.sin(tentacle.wobblePhase2 * 1.7 + tIdx) * wobbleAmount * 0.35 * tentacle.extension;
        const noiseWobble = noise.noise2D(tIdx * 0.3 + t * 0.2, tentacle.wobblePhase * 0.5) * wobbleAmount * 0.5 * tentacle.extension;
        const flowWobble = Math.sin(t * flowSpeed + tentacle.baseAngle * 2) * baseIdleWobble;
        
        const totalWobble1 = wobble1 + flowWobble + noiseWobble;
        const totalWobble2 = wobble2 - flowWobble * 0.6 - noiseWobble * 0.5;
        
        const ctrl1Dist = fullLength * 0.33;
        const ctrl2Dist = fullLength * 0.66;
        
        const ctrl1X = cx + Math.cos(tentacle.currentAngle) * (orbRadius + ctrl1Dist) + Math.cos(perpAngle) * totalWobble1;
        const ctrl1Y = cy + Math.sin(tentacle.currentAngle) * (orbRadius + ctrl1Dist) + Math.sin(perpAngle) * totalWobble1;
        
        const ctrl2X = cx + Math.cos(tentacle.currentAngle) * (orbRadius + ctrl2Dist) + Math.cos(perpAngle) * totalWobble2;
        const ctrl2Y = cy + Math.sin(tentacle.currentAngle) * (orbRadius + ctrl2Dist) + Math.sin(perpAngle) * totalWobble2;

        tentacle.particles.forEach((particle, pIdx) => {
          const progress = pIdx / (PARTICLES_PER_TENTACLE - 1);
          
          particle.x = cubicBezier(progress, startX, ctrl1X, ctrl2X, endX);
          particle.y = cubicBezier(progress, startY, ctrl1Y, ctrl2Y, endY);
          
          // Smooth opacity falloff using smoothstep
          const baseFade = smoothstep(0.95, 0, progress);
          const extensionFade = 0.55 + tentacle.extension * 0.45;
          
          let pulseMultiplier = 1;
          if (st === 'typing') {
            const pulsePhase = t * 7 - progress * 2.5;
            pulseMultiplier = 0.55 + 0.45 * Math.sin(pulsePhase);
          }
          if (st === 'tool-use') {
            pulseMultiplier = 0.75 + 0.25 * Math.sin(t * 4.5 + pIdx * 0.35);
          }
          
          particle.opacity = baseFade * extensionFade * pulseMultiplier;
          
          const baseSize = 9.0 - progress * 8.0;
          particle.size = Math.max(0.8, baseSize * (0.55 + 0.45 * tentacle.extension));
        });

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

      // ============================================
      // AMBIENT BACKGROUND PARTICLES with curl noise
      // ============================================
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          
          const centerX = canvas.width / 2;
          const centerY = canvas.height / 2;
          
          ambientParticlesRef.current.forEach((p, i) => {
            // Curl noise for fluid motion
            const curl = noise.curl2D(
              p.x * 0.002 + p.noiseOffsetX,
              p.y * 0.002 + t * 0.05 + p.noiseOffsetY
            );
            
            p.vx += curl.x * 0.15;
            p.vy += curl.y * 0.15;
            
            // Gentle attraction to center
            const dx = centerX - p.x;
            const dy = centerY - p.y;
            const distToCenter = Math.sqrt(dx * dx + dy * dy);
            if (distToCenter > 300) {
              p.vx += (dx / distToCenter) * 0.02;
              p.vy += (dy / distToCenter) * 0.02;
            }
            
            // Mouse repulsion
            if (mouseRef.current.active) {
              const mouseWorldX = centerX + mouseRef.current.x;
              const mouseWorldY = centerY + mouseRef.current.y;
              const mdx = p.x - mouseWorldX;
              const mdy = p.y - mouseWorldY;
              const mdist = Math.sqrt(mdx * mdx + mdy * mdy);
              if (mdist < 200 && mdist > 0) {
                const repel = (1 - mdist / 200) * 0.8;
                p.vx += (mdx / mdist) * repel;
                p.vy += (mdy / mdist) * repel;
              }
            }
            
            // Damping
            p.vx *= 0.98;
            p.vy *= 0.98;
            
            // Update position
            p.x += p.vx;
            p.y += p.vy;
            
            // Wrap around edges
            if (p.x < -50) p.x = canvas.width + 50;
            if (p.x > canvas.width + 50) p.x = -50;
            if (p.y < -50) p.y = canvas.height + 50;
            if (p.y > canvas.height + 50) p.y = -50;
            
            // Pulsing opacity
            const pulseOpacity = p.opacity * (0.6 + 0.4 * Math.sin(t * 0.5 + i * 0.1));
            
            // Draw with glow
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = pulseOpacity;
            ctx.fill();
            
            // Subtle glow
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size * 2, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = pulseOpacity * 0.2;
            ctx.fill();
          });
          
          ctx.globalAlpha = 1;
        }
      }

      rafRef.current = requestAnimationFrame(animate);
    };

    rafRef.current = requestAnimationFrame(animate);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('deviceorientation', handleDeviceOrientation);
      cancelAnimationFrame(rafRef.current);
    };
  }, [handleMouseMove, handleMouseLeave, handleDeviceOrientation, requestDeviceMotion]);

  // Handle canvas resize
  useEffect(() => {
    const handleResize = () => {
      if (canvasRef.current) {
        canvasRef.current.width = window.innerWidth;
        canvasRef.current.height = window.innerHeight;
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (state === 'error') {
      errorFlashRef.current = 0;
    }
  }, [state]);

  const visualState = state === 'waiting' ? 'idle' : state;

  return (
    <div className="nim-orb-fullscreen-wrapper">
      {/* Background ambient particles canvas */}
      <canvas
        ref={canvasRef}
        className="nim-orb-fullscreen-canvas"
      />
      
      {/* Main orb container */}
      <div
        ref={containerRef}
        className={`nim-orb-fullscreen nim-orb-fullscreen--${visualState}`}
        onClick={onOrbClick}
      >
        <svg
          ref={svgRef}
          viewBox="-500 -500 1100 1100"
          className="nim-orb-fullscreen__svg"
          style={{ overflow: 'visible' }}
        >
          <defs>
            <filter id={filterId} x="-20%" y="-20%" width="140%" height="140%">
              <feTurbulence
                ref={turbRef}
                type="fractalNoise"
                baseFrequency="0.012 0.014"
                numOctaves={4}
                seed={1}
                result="turb"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="turb"
                scale={5}
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>

            <filter id={glowFilterId} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="8" result="blur" />
              <feComposite in="SourceGraphic" in2="blur" operator="over" />
            </filter>

            <filter id={tentacleGlowId} x="-600%" y="-600%" width="1300%" height="1300%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            <radialGradient id={outerGradId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#00C9A7" stopOpacity={0.3} />
              <stop offset="50%" stopColor="#00D4FF" stopOpacity={0.18} />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0.06} />
            </radialGradient>

            <radialGradient id={midGradId} cx="45%" cy="42%" r="50%">
              <stop offset="0%" stopColor="#00D4FF" stopOpacity={0.65} />
              <stop offset="60%" stopColor="#00C9A7" stopOpacity={0.45} />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0.18} />
            </radialGradient>

            <radialGradient id={coreGradId} cx="42%" cy="38%" r="55%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity={0.98} />
              <stop offset="35%" stopColor="#e0fffa" stopOpacity={0.92} />
              <stop offset="75%" stopColor="#00C9A7" stopOpacity={0.88} />
              <stop offset="100%" stopColor="#00D4FF" stopOpacity={0.65} />
            </radialGradient>
          </defs>

          {/* Tentacle particles behind orb */}
          <g className="nim-orb-fullscreen__tentacles" filter={`url(#${tentacleGlowId})`} style={{ pointerEvents: 'none' }}>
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
                    className="nim-orb-fullscreen__tentacle-particle"
                  />
                ))}
              </g>
            ))}
          </g>

          <g filter={`url(#${filterId})`}>
            <path
              ref={outerPathRef}
              d="M50 5 Q95 50 50 95 Q5 50 50 5 Z"
              fill={`url(#${outerGradId})`}
              className="nim-orb-fullscreen__outer"
            />

            <path
              ref={midPathRef}
              d="M50 18 Q82 50 50 82 Q18 50 50 18 Z"
              fill={`url(#${midGradId})`}
              className="nim-orb-fullscreen__mid"
            />

            <path
              ref={coreGlowRef}
              d="M50 34 Q66 50 50 66 Q34 50 50 34 Z"
              fill="#00C9A7"
              opacity={0.35}
              filter={`url(#${glowFilterId})`}
              className="nim-orb-fullscreen__core-glow"
            />

            <path
              ref={corePathRef}
              d="M50 34 Q66 50 50 66 Q34 50 50 34 Z"
              fill={`url(#${coreGradId})`}
              className="nim-orb-fullscreen__core"
            />
          </g>
        </svg>
      </div>
    </div>
  );
}

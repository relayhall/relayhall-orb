import type { HostTheme } from '../core/bridgeClient';
import {
  DEFAULT_ORB_TEAL_STOPS,
  type NormalizedOrbBranding,
  type OrbHoldOverlay,
  type OrbVisualState,
} from '../core/orbState';
import { resolveBrandingMark } from '../design/catalogue';
import type { ParsedSvgMark, ResolvedDesign } from '../design/types';
import {
  flattenPathToPolygons,
  parseHex,
  parseTransformList,
  resolveColorSpec,
} from '../design/validatorCore.js';
import {
  createDegradeTracker,
  createMorphController,
  cubicInOut,
  recordFrameScriptTime,
  setMorphTarget,
  stepAnimTimeSec,
  stepMorph,
  type MotionSetting,
} from './morphController';

const PERIOD_SEC = 9;
const TAU = Math.PI * 2;
const SPRITE_LEVELS = 32;

const OPTION_B_STAGE_BG: Record<HostTheme, string> = {
  'relay-dark': '#070a10',
  'relay-light': '#0b1118', // Option B dark jewel well preserves glow & brand palette across themes
  'high-contrast': '#000000',
};

const STALE_STOPS = ['#475569', '#64748b', '#94a3b8'];
const ERROR_STOPS = ['#dc2626', '#ea580c', '#fb923c', '#fef08a'];
const HIGH_CONTRAST_ERROR_STOPS = ['#fb923c', '#fde047', '#fef08a'];

export type OrbitMode = 'smart-rings' | 'smart-dots' | 'none';

export interface NebulaRenderInput {
  state: OrbVisualState;
  energy: number;
  targetMorph: number;
  hold: OrbHoldOverlay | null;
  theme: HostTheme;
  motionSetting: MotionSetting;
  reducedMotion: boolean;
  activeCount?: number;
  orbitMode?: OrbitMode;
  orbitSpeed?: number; // 0.35 .. 2.2 (1.0 = calm V2.2 default)
  cloudCrispness?: number; // 0.20 .. 0.88 (0.82 locked default)
  sparkleIntensity?: number; // 0.30 .. 2.0 (0.70 locked default)
  branding?: NormalizedOrbBranding | null;
}

type ParticleKind = 'puff' | 'dust' | 'spark';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const cl = clamp01(c);
  return 255 * (cl <= 0.0031308 ? cl * 12.92 : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    const tt = ((t % 1) + 1) % 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, hn) * 255),
    Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  ];
}

/**
 * Automatically derives a harmonious yet distinct bright highlight shade from
 * the active brand palette stops so orbiting agent dots stay visible and cohesive.
 */
export function deriveAgentDotColors(rgbs: Array<[number, number, number]>): {
  core: [number, number, number];
  glow: [number, number, number];
} {
  const anchor = rgbs[Math.min(Math.floor(rgbs.length * 0.65), rgbs.length - 1)] ?? [45, 212, 191];
  const [h, s] = rgbToHsl(anchor[0], anchor[1], anchor[2]);
  const shiftedHue = h + 22 / 360;
  return {
    core: hslToRgb(shiftedHue, Math.max(0.72, s), 0.88),
    glow: hslToRgb(shiftedHue, Math.max(0.8, s), 0.66),
  };
}

function sampleSpectrumRgb(rgbLin: number[][], u: number): [number, number, number] {
  if (rgbLin.length <= 1) {
    const single = rgbLin[0] ?? [0.05, 0.5, 0.45];
    return [
      Math.round(linearToSrgb(single[0])),
      Math.round(linearToSrgb(single[1])),
      Math.round(linearToSrgb(single[2])),
    ];
  }
  const clamped = clamp01(u);
  const x = clamped * (rgbLin.length - 1);
  const i = Math.min(Math.floor(x), rgbLin.length - 2);
  const f = x - i;
  const a = rgbLin[i];
  const b = rgbLin[Math.min(i + 1, rgbLin.length - 1)];
  return [
    Math.round(linearToSrgb(a[0] + (b[0] - a[0]) * f)),
    Math.round(linearToSrgb(a[1] + (b[1] - a[1]) * f)),
    Math.round(linearToSrgb(a[2] + (b[2] - a[2]) * f)),
  ];
}

function buildSprites(
  colorsHex: string[],
  existingClouds?: HTMLCanvasElement[],
  existingSparks?: HTMLCanvasElement[],
): {
  clouds: HTMLCanvasElement[];
  sparks: HTMLCanvasElement[];
  resolvedRgbs: Array<[number, number, number]>;
} {
  const CLOUD_SPR = 64;
  const SPARK_SPR = 28;
  const safeHexes = colorsHex.length > 0 ? colorsHex : [...DEFAULT_ORB_TEAL_STOPS];
  const rgbLin = safeHexes.map((h) => {
    const rgb = parseHex(h) ?? [20, 184, 166];
    return rgb.map(srgbToLinear);
  });

  const clouds: HTMLCanvasElement[] = existingClouds ?? [];
  const sparks: HTMLCanvasElement[] = existingSparks ?? [];
  const resolvedRgbs: Array<[number, number, number]> = [];

  for (let l = 0; l < SPRITE_LEVELS; l++) {
    const u = l / (SPRITE_LEVELS - 1);
    const [r, g, b] = sampleSpectrumRgb(rgbLin, u);
    resolvedRgbs.push([r, g, b]);

    let cc = clouds[l];
    if (!cc) {
      cc = document.createElement('canvas');
      cc.width = CLOUD_SPR;
      cc.height = CLOUD_SPR;
      clouds[l] = cc;
    } else {
      if (cc.width !== CLOUD_SPR) cc.width = CLOUD_SPR;
      if (cc.height !== CLOUD_SPR) cc.height = CLOUD_SPR;
    }
    const cx = cc.getContext('2d');
    if (cx) {
      cx.clearRect(0, 0, CLOUD_SPR, CLOUD_SPR);
      const grad = cx.createRadialGradient(
        CLOUD_SPR / 2,
        CLOUD_SPR / 2,
        0,
        CLOUD_SPR / 2,
        CLOUD_SPR / 2,
        CLOUD_SPR / 2,
      );
      grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
      grad.addColorStop(0.32, `rgba(${r},${g},${b},0.62)`);
      grad.addColorStop(0.68, `rgba(${r},${g},${b},0.18)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      cx.fillStyle = grad;
      cx.fillRect(0, 0, CLOUD_SPR, CLOUD_SPR);
    }

    let sc = sparks[l];
    if (!sc) {
      sc = document.createElement('canvas');
      sc.width = SPARK_SPR;
      sc.height = SPARK_SPR;
      sparks[l] = sc;
    } else {
      if (sc.width !== SPARK_SPR) sc.width = SPARK_SPR;
      if (sc.height !== SPARK_SPR) sc.height = SPARK_SPR;
    }
    const sx = sc.getContext('2d');
    if (sx) {
      sx.clearRect(0, 0, SPARK_SPR, SPARK_SPR);
      const grad = sx.createRadialGradient(
        SPARK_SPR / 2,
        SPARK_SPR / 2,
        0,
        SPARK_SPR / 2,
        SPARK_SPR / 2,
        SPARK_SPR / 2,
      );
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.24, `rgba(${Math.min(255, r + 90)},${Math.min(255, g + 90)},${Math.min(255, b + 90)},0.95)`);
      grad.addColorStop(0.58, `rgba(${r},${g},${b},0.34)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      sx.fillStyle = grad;
      sx.fillRect(0, 0, SPARK_SPR, SPARK_SPR);
    }
  }

  return { clouds, sparks, resolvedRgbs };
}

interface Particle {
  kind: ParticleKind;
  ox: number;
  oy: number;
  oz: number;
  qo: number;
  lx: number;
  ly: number;
  ql: number;
  depth: number;
  rank: number;
  size: number;
  sparkSize: number;
  alpha: number;
  hueJitter: number;
  spin: number;
  wobblePhase: number;
  twinklePhase: number;
  twinkleFreq: number;
  driftPhase: number;
  driftFreq: number;
  driftAmp: number;
}

interface TextPlacement {
  text: string;
  font: string;
  x: number;
  y: number;
}

function measureTextInkBox(
  scratchCanvas: HTMLCanvasElement,
  text: string,
  fontFamily: string,
): {
  x: number;
  y: number;
  w: number;
  h: number;
  samplePx: number;
} {
  const samplePx = 140;
  const w = Math.max(240, Math.ceil(samplePx * text.length * 0.9 + 80));
  const h = 240;
  if (scratchCanvas.width !== w) scratchCanvas.width = w;
  if (scratchCanvas.height !== h) scratchCanvas.height = h;
  const cx = scratchCanvas.getContext('2d')!;
  cx.clearRect(0, 0, w, h);
  cx.fillStyle = '#ffffff';
  cx.font = `800 ${samplePx}px ${fontFamily}`;
  cx.textBaseline = 'alphabetic';
  cx.fillText(text, 30, 170);
  const d = cx.getImageData(0, 0, w, h).data;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      if (d[(yy * w + xx) * 4 + 3] > 24) {
        if (xx < x0) x0 = xx;
        if (xx > x1) x1 = xx;
        if (yy < y0) y0 = yy;
        if (yy > y1) y1 = yy;
      }
    }
  }
  if (x1 < x0) return { x: 30, y: 50, w: samplePx, h: samplePx, samplePx };
  return { x: x0, y: y0, w: x1 + 1 - x0, h: y1 + 1 - y0, samplePx };
}

function computeTextPlacement(scratchCanvas: HTMLCanvasElement, text: string, cssSize: number): TextPlacement {
  const clean = (text.trim() || 'RH').slice(0, 12);
  const fontFamily = '"Nunito Sans", "Inter", system-ui, -apple-system, sans-serif';
  const ink = measureTextInkBox(scratchCanvas, clean, fontFamily);
  const maxW = cssSize * (clean.length <= 3 ? 0.72 : 0.84);
  const maxH = cssSize * (clean.length <= 3 ? 0.56 : 0.42);
  const scale = Math.min(maxW / Math.max(1, ink.w), maxH / Math.max(1, ink.h));
  const fs = ink.samplePx * scale;
  const boxW = ink.w * scale;
  const boxH = ink.h * scale;
  const drawX = (cssSize - boxW) / 2 - (ink.x - 30) * scale;
  const drawY = (cssSize - boxH) / 2 - (ink.y - 170) * scale;
  return {
    text: clean,
    font: `800 ${fs.toFixed(2)}px ${fontFamily}`,
    x: drawX,
    y: drawY,
  };
}

function buildCombinedMarkPath(
  svg: ParsedSvgMark,
  cssSize: number,
  markFit: number,
): { path: Path2D; polys: Array<Array<[number, number]>> } {
  const [vx, vy, vw, vh] = svg.viewBox;
  const targetBox = cssSize * markFit;
  const scale = Math.min(targetBox / vw, targetBox / vh);
  const ox = (cssSize - vw * scale) / 2 - vx * scale;
  const oy = (cssSize - vh * scale) / 2 - vy * scale;
  const viewMat: [number, number, number, number, number, number] = [scale, 0, 0, scale, ox, oy];
  const combined = new Path2D();
  const polys: Array<Array<[number, number]>> = [];

  for (const s of svg.shapes) {
    const sm = parseTransformList(s.transforms);
    const m: [number, number, number, number, number, number] = [
      viewMat[0] * sm[0] + viewMat[2] * sm[1],
      viewMat[1] * sm[0] + viewMat[3] * sm[1],
      viewMat[0] * sm[2] + viewMat[2] * sm[3],
      viewMat[1] * sm[2] + viewMat[3] * sm[3],
      viewMat[0] * sm[4] + viewMat[2] * sm[5] + viewMat[4],
      viewMat[1] * sm[4] + viewMat[3] * sm[5] + viewMat[5],
    ];
    const p2 = new Path2D(s.pathData);
    if (typeof DOMMatrix !== 'undefined') {
      combined.addPath(p2, new DOMMatrix(m));
    } else {
      combined.addPath(p2);
    }
    const shapePolys = flattenPathToPolygons(s.pathData, m);
    for (const sp of shapePolys) polys.push(sp);
  }
  return { path: combined, polys };
}

export class NebulaMorphEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layerCanvas: HTMLCanvasElement;
  private layerCtx: CanvasRenderingContext2D;
  private clipCanvas: HTMLCanvasElement;
  private clipCtx: CanvasRenderingContext2D;
  private shapeCanvas: HTMLCanvasElement;
  private shapeCtx: CanvasRenderingContext2D;
  private underCanvas: HTMLCanvasElement;
  private underCtx: CanvasRenderingContext2D;
  private errUnderCanvas: HTMLCanvasElement;
  private errUnderCtx: CanvasRenderingContext2D;
  private staleUnderCanvas: HTMLCanvasElement;
  private staleUnderCtx: CanvasRenderingContext2D;
  private bloomCanvas: HTMLCanvasElement;
  private bloomCtx: CanvasRenderingContext2D;

  // Reusable scratch canvases for geometry sampling (prevents allocation leaks during live branding edits)
  private maskHardCanvas: HTMLCanvasElement;
  private maskSoftCanvas: HTMLCanvasElement;
  private textMeasureCanvas: HTMLCanvasElement;

  private cssSize: number;
  private dpr: number;
  private design: ResolvedDesign;
  private branding: NormalizedOrbBranding | null = null;
  private theme: HostTheme = 'relay-dark';

  private sprites: HTMLCanvasElement[] = [];
  private sparkSprites: HTMLCanvasElement[] = [];
  private paletteRgbs: Array<[number, number, number]> = [];
  private staleSprites: HTMLCanvasElement[] = [];
  private staleSparks: HTMLCanvasElement[] = [];
  private staleRgbs: Array<[number, number, number]> = [];
  private errorSprites: HTMLCanvasElement[] = [];
  private errorSparks: HTMLCanvasElement[] = [];
  private errorRgbs: Array<[number, number, number]> = [];

  private particles: Particle[] = [];
  private markPath: Path2D = new Path2D();
  private textPlacement: TextPlacement | null = null;
  private lastGeometryKey = '';
  private lastPaletteKey = '';
  private lastUnderKey = '';

  private ctrl;
  private input: NebulaRenderInput;
  private degrade = createDegradeTracker();
  private animTimeSec = 0;
  private lastAnimNowMs = -1;
  private rafId = 0;
  private hidden = false;
  private offscreen = false;
  private destroyed = false;
  private hasReceivedFirstUpdate = false;

  // Exposed for telemetry & testing
  public rafCount = 0;
  public lastScriptMs = 0;

  constructor(canvas: HTMLCanvasElement, design: ResolvedDesign, cssSize = 220) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    this.design = design;
    this.cssSize = Math.max(64, Math.round(cssSize));
    this.dpr = this.computeDpr(this.cssSize);
    this.canvas.width = Math.round(this.cssSize * this.dpr);
    this.canvas.height = Math.round(this.cssSize * this.dpr);

    const createOffscreen = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return [c, c.getContext('2d')!];
    };

    [this.layerCanvas, this.layerCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    [this.clipCanvas, this.clipCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    [this.shapeCanvas, this.shapeCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    [this.underCanvas, this.underCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    [this.errUnderCanvas, this.errUnderCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    [this.staleUnderCanvas, this.staleUnderCtx] = createOffscreen(this.canvas.width, this.canvas.height);
    const bloomPx = Math.max(48, Math.round(this.cssSize * 0.42));
    [this.bloomCanvas, this.bloomCtx] = createOffscreen(bloomPx, bloomPx);
    [this.maskHardCanvas] = createOffscreen(128, 128);
    [this.maskSoftCanvas] = createOffscreen(128, 128);
    [this.textMeasureCanvas] = createOffscreen(240, 240);

    this.ctrl = createMorphController(1, design.motion.morphMs);

    this.input = {
      state: 'idle',
      energy: 0,
      targetMorph: 1,
      hold: null,
      theme: this.theme,
      motionSetting: 'full',
      reducedMotion: false,
      activeCount: 0,
      orbitMode: 'smart-dots',
      orbitSpeed: 1.0,
      cloudCrispness: 0.82,
      sparkleIntensity: 0.85,
      branding: null,
    };

    this.syncStaticSprites();
    this.syncAssets(true);
  }

  private computeDpr(cssSize: number): number {
    const raw = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 2;
    if (cssSize <= 360) {
      return Math.min(2.5, Math.max(2, raw));
    }
    return Math.min(1.5, Math.max(1.5, raw));
  }

  public getMaxParticles(): number {
    if (this.particles.length > 0) return this.particles.length;
    return Math.min(960, Math.max(720, Math.round(720 * Math.pow(this.cssSize / 180, 0.55))));
  }

  private activeColors(): string[] {
    if (this.branding?.colors && this.branding.colors.length > 0) {
      return this.branding.colors;
    }
    const pal = this.design.palette[this.theme] ?? this.design.palette['relay-dark'];
    const resolved = pal.particles
      .map((c) => resolveColorSpec(c, this.theme))
      .filter((c): c is string => Boolean(c));
    return resolved.length > 0 ? resolved : [...DEFAULT_ORB_TEAL_STOPS];
  }

  private syncStaticSprites(): void {
    const staleBuilt = buildSprites(STALE_STOPS, this.staleSprites, this.staleSparks);
    this.staleSprites = staleBuilt.clouds;
    this.staleSparks = staleBuilt.sparks;
    this.staleRgbs = staleBuilt.resolvedRgbs;

    const errBuilt = buildSprites(ERROR_STOPS, this.errorSprites, this.errorSparks);
    this.errorSprites = errBuilt.clouds;
    this.errorSparks = errBuilt.sparks;
    this.errorRgbs = errBuilt.resolvedRgbs;
  }

  private syncAssets(force = false): void {
    const resolvedBrand = resolveBrandingMark(this.branding, this.design.svg);
    const geomKey = `${this.design.id}|${this.cssSize}|${this.dpr}|${resolvedBrand.mode}|${resolvedBrand.text ?? ''}|${resolvedBrand.mode === 'svg' ? (this.branding?.svg ?? '') : ''}`;
    const colors = this.activeColors();
    const paletteKey = colors.join(',');
    const underKey = `${geomKey}|${paletteKey}|${this.theme}`;

    if (force || geomKey !== this.lastGeometryKey) {
      this.rebuildGeometry(resolvedBrand.mode, resolvedBrand.text, resolvedBrand.svg);
      this.lastGeometryKey = geomKey;
    }
    if (force || paletteKey !== this.lastPaletteKey) {
      const built = buildSprites(colors, this.sprites, this.sparkSprites);
      this.sprites = built.clouds;
      this.sparkSprites = built.sparks;
      this.paletteRgbs = built.resolvedRgbs;
      this.lastPaletteKey = paletteKey;
    }
    if (force || underKey !== this.lastUnderKey) {
      this.rebuildUnderMark(colors);
      this.lastUnderKey = underKey;
    }
  }

  private rebuildGeometry(mode: 'default' | 'text' | 'svg', text: string | null, svgMark: ParsedSvgMark): void {
    const cssSize = this.cssSize;
    const { shapeCtx, dpr } = this;
    shapeCtx.save();
    shapeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    shapeCtx.clearRect(0, 0, cssSize, cssSize);
    shapeCtx.fillStyle = '#ffffff';

    if (mode === 'text' && text) {
      const tp = computeTextPlacement(this.textMeasureCanvas, text, cssSize);
      this.textPlacement = tp;
      shapeCtx.font = tp.font;
      shapeCtx.textBaseline = 'alphabetic';
      shapeCtx.fillText(tp.text, tp.x, tp.y);
    } else {
      this.textPlacement = null;
      const { path } = buildCombinedMarkPath(svgMark, cssSize, this.design.motion.markFit);
      this.markPath = path;
      shapeCtx.fill(this.markPath);
    }
    shapeCtx.restore();

    this.particles = this.buildParticles();
  }

  private sampleMasks(): { hard: Float32Array; soft: Float32Array; size: number } {
    const size = 128;
    const hx = this.maskHardCanvas.getContext('2d')!;
    hx.clearRect(0, 0, size, size);
    hx.drawImage(this.shapeCanvas, 0, 0, size, size);
    const hd = hx.getImageData(0, 0, size, size).data;

    const sx = this.maskSoftCanvas.getContext('2d')!;
    sx.clearRect(0, 0, size, size);
    sx.filter = `blur(${Math.max(2, Math.round(size * 0.018))}px)`;
    sx.drawImage(this.shapeCanvas, 0, 0, size, size);
    sx.filter = 'none';
    const sd = sx.getImageData(0, 0, size, size).data;

    const hard = new Float32Array(size * size);
    const soft = new Float32Array(size * size);
    for (let i = 0; i < size * size; i++) {
      hard[i] = hd[i * 4 + 3] / 255;
      soft[i] = sd[i * 4 + 3] / 255;
    }
    return { hard, soft, size };
  }

  private buildParticles(): Particle[] {
    const cssSize = this.cssSize;
    const count = Math.min(960, Math.max(720, Math.round(720 * Math.pow(cssSize / 180, 0.55))));
    const rnd = mulberry32(20261209);
    const cx = cssSize / 2;
    const cy = cssSize / 2;
    const R = cssSize * 0.36;
    const isSpiral = this.design.motion.nebula === 'spiral';
    const { hard, soft, size: gridSize } = this.sampleMasks();

    const sampleAt = (grid: Float32Array, px: number, py: number): number => {
      const gx = Math.min(gridSize - 1, Math.max(0, Math.floor((px / cssSize) * gridSize)));
      const gy = Math.min(gridSize - 1, Math.max(0, Math.floor((py / cssSize) * gridSize)));
      return grid[gy * gridSize + gx];
    };

    const boxMinX = cssSize * 0.06;
    const boxW = cssSize * 0.88;
    const sampleMark = (test: (x: number, y: number) => boolean): [number, number] => {
      for (let k = 0; k < 2400; k++) {
        const px = boxMinX + rnd() * boxW;
        const py = boxMinX + rnd() * boxW;
        if (test(px, py)) return [px, py];
      }
      return [cx + (rnd() - 0.5) * cssSize * 0.3, cy + (rnd() - 0.5) * cssSize * 0.25];
    };

    const nPuff = Math.round(count * 0.44);
    const nDust = Math.round(count * 0.32);

    const markPts: Array<{ lx: number; ly: number; ql: number; depth: number; kind: ParticleKind }> = [];
    for (let i = 0; i < count; i++) {
      const kind: ParticleKind = i < nPuff ? 'puff' : i < nPuff + nDust ? 'dust' : 'spark';
      let pt: [number, number];
      if (kind === 'puff') {
        pt = sampleMark((x, y) => sampleAt(hard, x, y) > 0.45);
      } else if (kind === 'dust') {
        pt = sampleMark((x, y) => {
          const s = sampleAt(soft, x, y);
          return s > 0.04 && s < 0.54 && sampleAt(hard, x, y) < 0.55;
        });
      } else {
        pt = sampleMark((x, y) => sampleAt(soft, x, y) > 0.22);
      }
      const ql = clamp01((pt[0] - boxMinX) / boxW);
      const depth = sampleAt(soft, pt[0], pt[1]);
      markPts.push({ lx: pt[0], ly: pt[1], ql, depth, kind });
    }

    const clumps: Array<[number, number, number]> = [];
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * TAU + rnd() * 0.5;
      const elev = (rnd() - 0.5) * Math.PI * 0.72;
      const cr = R * (0.24 + 0.42 * rnd());
      clumps.push([
        Math.cos(a) * Math.cos(elev) * cr,
        Math.sin(elev) * cr * 0.92,
        Math.sin(a) * Math.cos(elev) * cr,
      ]);
    }

    const orbPts: Array<{
      kind: ParticleKind;
      ox: number;
      oy: number;
      oz: number;
      qo: number;
    }> = [];

    for (let i = 0; i < count; i++) {
      const kind: ParticleKind = i < nPuff ? 'puff' : i < nPuff + nDust ? 'dust' : 'spark';
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (kind === 'puff') {
        const c = clumps[i % clumps.length];
        const theta = rnd() * TAU;
        const phi = Math.acos(2 * rnd() - 1);
        const r = R * (0.16 + 0.45 * Math.pow(rnd(), 0.72));
        const swirl = isSpiral ? (r / R) * 1.35 : 0;
        const ca = theta + swirl;
        dx = c[0] * 0.78 + Math.cos(ca) * Math.sin(phi) * r;
        dy = c[1] * 0.78 + Math.cos(phi) * r * 0.92;
        dz = c[2] * 0.78 + Math.sin(ca) * Math.sin(phi) * r;
      } else {
        const arm = i % 2;
        const radNorm = kind === 'dust' ? 0.35 + 0.65 * Math.pow(rnd(), 0.7) : 0.18 + 0.85 * Math.pow(rnd(), 0.62);
        const angle = (isSpiral ? arm * Math.PI + radNorm * 2.0 : rnd() * TAU) + (rnd() - 0.5) * 1.25;
        const elev = (rnd() - 0.5) * Math.PI * 0.72;
        const r3d = R * radNorm;
        dx = Math.cos(angle) * Math.cos(elev) * r3d;
        dy = Math.sin(angle) * Math.cos(elev) * r3d * 0.92;
        dz = Math.sin(elev) * r3d;
      }
      const qo = clamp01((dx * 0.75 - dy * 0.55) / (R * 1.85) + 0.5);
      orbPts.push({ kind, ox: cx + dx, oy: cy + dy, oz: dz, qo });
    }

    const result: Particle[] = [];
    const buildKind = (kind: ParticleKind, offsetStart: number, offsetEnd: number) => {
      const oSub = orbPts.slice(offsetStart, offsetEnd).sort((a, b) => a.ox - b.ox);
      const mSub = markPts.slice(offsetStart, offsetEnd).sort((a, b) => a.lx - b.lx);
      const len = oSub.length;
      for (let i = 0; i < len; i++) {
        const o = oSub[i];
        const mPt = mSub[i];
        const rank = len > 1 ? i / (len - 1) : 0.5;
        const baseSize =
          kind === 'puff'
            ? Math.max(5.5, cssSize * (0.056 + 0.056 * rnd()))
            : kind === 'dust'
              ? Math.max(4.0, cssSize * (0.04 + 0.044 * rnd()))
              : Math.max(2.4, cssSize * (0.022 + 0.022 * rnd()));
        const baseAlpha =
          kind === 'puff'
            ? 0.038 + 0.048 * rnd()
            : kind === 'dust'
              ? 0.036 + 0.048 * rnd()
              : 0.48 + 0.5 * rnd();

        result.push({
          kind,
          ox: o.ox,
          oy: o.oy,
          oz: o.oz,
          qo: o.qo,
          lx: mPt.lx,
          ly: mPt.ly,
          ql: mPt.ql,
          depth: mPt.depth,
          rank,
          size: baseSize,
          sparkSize: Math.max(2.8, cssSize * (0.025 + 0.025 * rnd())),
          alpha: baseAlpha,
          hueJitter: (rnd() - 0.5) * 0.2,
          spin: rnd() < 0.5 ? -1 : 1,
          wobblePhase: rnd() * TAU,
          twinklePhase: rnd() * TAU,
          twinkleFreq: 1 + Math.floor(rnd() * 3),
          driftPhase: rnd() * TAU,
          driftFreq: 1 + Math.floor(rnd() * 2),
          driftAmp: cssSize * (kind === 'dust' ? 0.013 + 0.015 * rnd() : 0.007 + 0.01 * rnd()),
        });
      }
    };

    buildKind('puff', 0, nPuff);
    buildKind('dust', nPuff, nPuff + nDust);
    buildKind('spark', nPuff + nDust, count);
    return result;
  }

  private rebuildUnderMark(colors: string[]): void {
    const { underCtx, errUnderCtx, staleUnderCtx, cssSize, dpr } = this;

    const paintUnder = (targetCtx: CanvasRenderingContext2D, stops: string[], highContrastSolid?: string) => {
      targetCtx.save();
      targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      targetCtx.clearRect(0, 0, cssSize, cssSize);

      if (highContrastSolid && this.theme === 'high-contrast') {
        targetCtx.fillStyle = highContrastSolid;
      } else if (stops.length === 1) {
        targetCtx.fillStyle = stops[0];
      } else {
        const grad = targetCtx.createLinearGradient(cssSize * 0.12, 0, cssSize * 0.88, 0);
        stops.forEach((c, idx) => grad.addColorStop(idx / Math.max(1, stops.length - 1), c));
        targetCtx.fillStyle = grad;
      }

      if (this.textPlacement) {
        targetCtx.font = this.textPlacement.font;
        targetCtx.textBaseline = 'alphabetic';
        targetCtx.fillText(this.textPlacement.text, this.textPlacement.x, this.textPlacement.y);
      } else {
        targetCtx.fill(this.markPath);
      }
      targetCtx.restore();
    };

    paintUnder(underCtx, colors, '#ffffff');
    paintUnder(
      errUnderCtx,
      this.theme === 'high-contrast' ? HIGH_CONTRAST_ERROR_STOPS : ERROR_STOPS,
    );
    paintUnder(staleUnderCtx, ['#8892a0'], '#d9dee5');
  }

  public setDesign(design: ResolvedDesign): void {
    if (design.id === this.design.id && this.branding === null) return;
    this.design = design;
    this.syncAssets(false);
  }

  public setVisibility(hidden: boolean, offscreen: boolean): void {
    const wasPaused = this.hidden || this.offscreen;
    this.hidden = hidden;
    this.offscreen = offscreen;
    if (hidden || offscreen) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    } else if (wasPaused && !this.destroyed) {
      this.paintAndSchedule(performance.now());
    }
  }

  public resize(cssSize: number): void {
    if (this.destroyed) return;
    const nextCss = Math.max(64, Math.round(cssSize));
    const nextDpr = this.computeDpr(nextCss);
    if (nextCss === this.cssSize && Math.abs(nextDpr - this.dpr) < 0.01) return;

    this.cssSize = nextCss;
    this.dpr = nextDpr;
    const pxW = Math.round(nextCss * nextDpr);
    const pxH = pxW;
    this.canvas.width = pxW;
    this.canvas.height = pxH;
    this.layerCanvas.width = pxW;
    this.layerCanvas.height = pxH;
    this.clipCanvas.width = pxW;
    this.clipCanvas.height = pxH;
    this.shapeCanvas.width = pxW;
    this.shapeCanvas.height = pxH;
    this.underCanvas.width = pxW;
    this.underCanvas.height = pxH;
    this.errUnderCanvas.width = pxW;
    this.errUnderCanvas.height = pxH;
    this.staleUnderCanvas.width = pxW;
    this.staleUnderCanvas.height = pxH;
    const bloomPx = Math.max(48, Math.round(nextCss * 0.42));
    this.bloomCanvas.width = bloomPx;
    this.bloomCanvas.height = bloomPx;

    this.syncAssets(true);
    this.paintAndSchedule(performance.now());
  }

  public update(next: NebulaRenderInput): void {
    if (this.destroyed) return;
    this.theme = next.theme;
    this.branding = next.branding ?? null;

    this.syncAssets(false);

    const now = performance.now();
    this.input = {
      ...next,
      activeCount: next.activeCount ?? 0,
      orbitMode: next.orbitMode ?? 'smart-dots',
      orbitSpeed: next.orbitSpeed ?? 1.0,
      cloudCrispness: next.cloudCrispness ?? 0.82,
      sparkleIntensity: next.sparkleIntensity ?? 0.85,
    };

    const effectiveMorphTarget =
      next.state === 'error' || next.state === 'stale' || next.state === 'empty'
        ? 1
        : next.targetMorph;

    if (!this.hasReceivedFirstUpdate) {
      this.ctrl.m = effectiveMorphTarget;
      this.ctrl.fromM = effectiveMorphTarget;
      this.ctrl.targetM = effectiveMorphTarget;
      this.hasReceivedFirstUpdate = true;
    } else {
      setMorphTarget(this.ctrl, effectiveMorphTarget, now);
    }
    this.paintAndSchedule(now);
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    const offscreens = [
      this.layerCanvas,
      this.clipCanvas,
      this.shapeCanvas,
      this.underCanvas,
      this.errUnderCanvas,
      this.staleUnderCanvas,
      this.bloomCanvas,
      this.maskHardCanvas,
      this.maskSoftCanvas,
      this.textMeasureCanvas,
      ...this.sprites,
      ...this.sparkSprites,
      ...this.staleSprites,
      ...this.staleSparks,
      ...this.errorSprites,
      ...this.errorSparks,
    ];
    for (const c of offscreens) {
      c.width = 0;
      c.height = 0;
    }
    this.sprites = [];
    this.sparkSprites = [];
    this.staleSprites = [];
    this.staleSparks = [];
    this.errorSprites = [];
    this.errorSparks = [];
    this.particles = [];
  }

  private paintAndSchedule(nowMs: number): void {
    if (this.destroyed) return;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.hidden || this.offscreen) return;

    const staticMode =
      this.input.reducedMotion || this.input.motionSetting === 'still' || this.degrade.level >= 3;
    const isStaleOrError =
      this.input.state === 'error' || this.input.state === 'stale' || this.input.state === 'empty';

    const m = staticMode
      ? isStaleOrError
        ? 1
        : this.input.targetMorph
      : stepMorph(this.ctrl, nowMs);

    this.paintFrame(nowMs, m);
    this.ctrl.lastFrameMs = nowMs;

    const needsLoop =
      !staticMode &&
      (Math.abs(m - this.ctrl.targetM) > 0.0005 ||
        this.input.state === 'working' ||
        this.input.state === 'idle' ||
        this.input.state === 'empty' ||
        this.input.state === 'stale' ||
        this.input.state === 'error');

    if (needsLoop) {
      const fps = this.input.motionSetting === 'gentle' || isStaleOrError ? 18 : 30;
      const interval = 1000 / fps;
      const tick = (frameNow: number) => {
        this.rafId = 0;
        if (this.hidden || this.offscreen || this.destroyed) return;
        if (frameNow - this.ctrl.lastFrameMs < interval - 2) {
          this.rafId = requestAnimationFrame(tick);
          return;
        }
        this.rafCount++;
        this.paintAndSchedule(frameNow);
      };
      this.rafId = requestAnimationFrame(tick);
    }
  }

  private computeAgentOrbits(
    cx: number,
    cy: number,
    cssSize: number,
    orbitPh: number,
    breath: number,
    activeCount: number,
  ): {
    tracks: Array<{ rMaj: number; rMin: number; tilt: number; alpha: number }>;
    backDots: Array<{ x: number; y: number; r: number; tail: Array<[number, number]> }>;
    frontDots: Array<{ x: number; y: number; r: number; tail: Array<[number, number]> }>;
  } {
    const N = Math.max(1, activeCount);
    const ringCount = N === 1 ? 1 : N <= 5 ? 2 : N <= 15 ? 3 : 4;
    const dotTotal = N <= 15 ? N : Math.min(32, N);

    const tracks: Array<{ rMaj: number; rMin: number; tilt: number; alpha: number }> = [];
    const backDots: Array<{ x: number; y: number; r: number; tail: Array<[number, number]> }> = [];
    const frontDots: Array<{ x: number; y: number; r: number; tail: Array<[number, number]> }> = [];

    const presets = [
      { maj: 0.425, minFrac: 0.34, tilt: -0.44, speed: 0.38 },
      { maj: 0.445, minFrac: 0.31, tilt: 0.56, speed: -0.31 },
      { maj: 0.395, minFrac: 0.42, tilt: 1.18, speed: 0.26 },
      { maj: 0.46, minFrac: 0.28, tilt: -1.12, speed: -0.22 },
    ];

    for (let r = 0; r < ringCount; r++) {
      const cfg = presets[r % presets.length];
      const rMaj = cssSize * (cfg.maj + 0.012 * breath);
      const rMin = rMaj * (cfg.minFrac + 0.04 * Math.sin(orbitPh * 0.5 + r));
      const tilt = cfg.tilt + 0.05 * Math.sin(orbitPh * 0.35 + r * 1.4);
      tracks.push({ rMaj, rMin, tilt, alpha: 0.18 });

      const dotsOnRing = Math.floor(dotTotal / ringCount) + (r < dotTotal % ringCount ? 1 : 0);
      const cosT = Math.cos(tilt);
      const sinT = Math.sin(tilt);

      for (let d = 0; d < dotsOnRing; d++) {
        const baseA = orbitPh * cfg.speed + (d / Math.max(1, dotsOnRing)) * TAU + r * 0.9;
        const pointAt = (ang: number): [number, number, number] => {
          const lx = Math.cos(ang) * rMaj;
          const ly = Math.sin(ang) * rMin;
          return [cx + lx * cosT - ly * sinT, cy + lx * sinT + ly * cosT, Math.sin(ang)];
        };
        const [x, y, depthSin] = pointAt(baseA);
        const dir = cfg.speed >= 0 ? -1 : 1;
        const tail: Array<[number, number]> = [
          pointAt(baseA + dir * 0.085).slice(0, 2) as [number, number],
          pointAt(baseA + dir * 0.17).slice(0, 2) as [number, number],
        ];
        const dot = {
          x,
          y,
          r: Math.max(1.6, cssSize * (N >= 12 ? 0.0105 : N >= 6 ? 0.0125 : 0.0155)),
          tail,
        };
        if (depthSin < 0) backDots.push(dot);
        else frontDots.push(dot);
      }
    }

    return { tracks, backDots, frontDots };
  }

  private drawOrbitLayer(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tracks: Array<{ rMaj: number; rMin: number; tilt: number; alpha: number }>,
    dots: Array<{ x: number; y: number; r: number; tail: Array<[number, number]> }>,
    orbWeight: number,
    drawRings: boolean,
    midRgb: [number, number, number],
    dotColors: { core: [number, number, number]; glow: [number, number, number] },
  ): void {
    if (orbWeight <= 0.02) return;
    if (this.theme === 'high-contrast') {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#ffffff';
      for (const d of dots) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, Math.max(2.5, d.r * 1.15), 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    const { core, glow } = dotColors;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (drawRings) {
      for (const tr of tracks) {
        ctx.strokeStyle = `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},${(tr.alpha * orbWeight).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.9, this.cssSize * 0.006);
        ctx.beginPath();
        ctx.ellipse(cx, cy, tr.rMaj, tr.rMin, tr.tilt, 0, TAU);
        ctx.stroke();
      }
    }

    for (const d of dots) {
      for (let t = 0; t < d.tail.length; t++) {
        const [tx, ty] = d.tail[t];
        const frac = (1 - t / d.tail.length) * 0.32 * orbWeight;
        ctx.fillStyle = `rgba(${glow[0]},${glow[1]},${glow[2]},${frac.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(tx, ty, d.r * (0.58 - t * 0.16), 0, TAU);
        ctx.fill();
      }
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r * 2.05);
      g.addColorStop(0, `rgba(${core[0]},${core[1]},${core[2]},${(0.98 * orbWeight).toFixed(3)})`);
      g.addColorStop(0.32, `rgba(${glow[0]},${glow[1]},${glow[2]},${(0.58 * orbWeight).toFixed(3)})`);
      g.addColorStop(1, `rgba(${glow[0]},${glow[1]},${glow[2]},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 2.05, 0, TAU);
      ctx.fill();
    }

    ctx.restore();
  }

  public paintFrame(nowMs: number, m: number): void {
    const t0 = performance.now();
    const { ctx, layerCtx, clipCtx, bloomCtx, cssSize, dpr } = this;
    const stageHex = OPTION_B_STAGE_BG[this.theme] ?? '#070a10';
    const staticMode =
      this.input.reducedMotion || this.input.motionSetting === 'still' || this.degrade.level >= 3;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssSize, cssSize);
    ctx.fillStyle = stageHex;
    ctx.fillRect(0, 0, cssSize, cssSize);

    const cx = cssSize / 2;
    const cy = cssSize / 2;

    const isError = this.input.state === 'error';
    // Unify Empty (0 sessions) with Stale so zero-sessions shows the same calm silver cloud mark
    const isStaleLike = this.input.state === 'stale' || this.input.state === 'empty';

    if (staticMode) {
      if (isStaleLike) {
        ctx.globalAlpha = 0.78;
        ctx.drawImage(this.staleUnderCanvas, 0, 0, cssSize, cssSize);
      } else if (isError) {
        ctx.globalAlpha = 0.94;
        ctx.drawImage(this.errUnderCanvas, 0, 0, cssSize, cssSize);
      } else {
        const rgbs = this.paletteRgbs;
        const midRgb = rgbs[Math.min(12, rgbs.length - 1)] ?? [20, 184, 166];
        if (this.input.state === 'working' && this.theme !== 'high-contrast') {
          const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, cssSize * 0.48);
          glow.addColorStop(0, `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},0.24)`);
          glow.addColorStop(0.6, `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},0.08)`);
          glow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, cssSize, cssSize);
        }
        ctx.globalAlpha = 0.92;
        ctx.drawImage(this.underCanvas, 0, 0, cssSize, cssSize);
        if (this.input.state === 'working' && (this.input.activeCount ?? 0) > 0) {
          const dotColors = deriveAgentDotColors(rgbs);
          const staticOrbits = this.computeAgentOrbits(
            cx,
            cy,
            cssSize,
            0.4,
            0,
            this.input.activeCount ?? 1,
          );
          this.drawOrbitLayer(
            ctx,
            cx,
            cy,
            staticOrbits.tracks,
            [...staticOrbits.backDots, ...staticOrbits.frontDots],
            1,
            false,
            midRgb,
            dotColors,
          );
        }
      }
      ctx.restore();
      this.lastScriptMs = performance.now() - t0;
      return;
    }

    const speedFactor = isError
      ? 0.42
      : isStaleLike
        ? 0.34
        : this.input.state === 'idle' && m >= 0.999
          ? 0.65
          : 0.72 + 0.68 * this.input.energy;

    this.animTimeSec = stepAnimTimeSec(this.animTimeSec, this.lastAnimNowMs, nowMs, speedFactor);
    this.lastAnimNowMs = nowMs;

    const ph = (TAU * this.animTimeSec) / PERIOD_SEC;
    const waveOffset = this.animTimeSec / PERIOD_SEC;
    const breath = 0.5 - 0.5 * Math.cos(ph * 2);

    const cloudSprites = isError ? this.errorSprites : isStaleLike ? this.staleSprites : this.sprites;
    const sparkSprites = isError ? this.errorSparks : isStaleLike ? this.staleSparks : this.sparkSprites;
    const rgbs = isError ? this.errorRgbs : isStaleLike ? this.staleRgbs : this.paletteRgbs;
    const activeUnderCanvas = isError ? this.errUnderCanvas : this.underCanvas;
    const stride = this.input.motionSetting === 'gentle' || this.degrade.level >= 1 ? 2 : 1;

    const midRgb = rgbs[Math.min(12, rgbs.length - 1)] ?? [20, 184, 166];
    const hiRgb = rgbs[Math.min(26, rgbs.length - 1)] ?? [153, 246, 228];

    // 1. Deep ambient radial glow on Option B dark stage
    if (this.theme !== 'high-contrast') {
      const auraIntensity = isStaleLike ? 0.36 : isError ? 0.92 + 0.25 * breath : 0.85 + 0.3 * this.input.energy + 0.22 * breath;
      const aura = ctx.createRadialGradient(cx, cy, 0, cx, cy, cssSize * 0.52);
      aura.addColorStop(0, `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},${(0.24 * auraIntensity).toFixed(3)})`);
      aura.addColorStop(0.55, `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},${(0.09 * auraIntensity).toFixed(3)})`);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, cssSize, cssSize);
    }

    // 2. Smart Agent Orbits (slowed ~3x orbital speeds, smart-dots only, palette-harmonized)
    const orbWeight = 1 - smoothstep(0.55, 0.96, m);
    const orbitMode = this.input.orbitMode ?? 'smart-dots';
    const showOrbits = !isError && !isStaleLike && orbitMode !== 'none' && orbWeight > 0.02;
    const orbitPh = ph * Math.max(0.25, this.input.orbitSpeed ?? 1.0);
    const dotColors = deriveAgentDotColors(this.paletteRgbs);
    const orbitData = showOrbits
      ? this.computeAgentOrbits(cx, cy, cssSize, orbitPh, breath, this.input.activeCount ?? 1)
      : null;

    if (orbitData) {
      this.drawOrbitLayer(
        ctx,
        cx,
        cy,
        orbitData.tracks,
        orbitData.backDots,
        orbWeight,
        false, // smart-dots only (no rings)
        midRgb,
        dotColors,
      );
    }

    // 3. Volumetric clouds + shimmering interior brand clouds onto layerCanvas
    const ry = ph * 0.82;
    const rx = 0.22 * Math.sin(ph * 1.1);
    const cosY = Math.cos(ry);
    const sinY = Math.sin(ry);
    const cosX = Math.cos(rx);
    const sinX = Math.sin(rx);
    const orbR = cssSize * 0.36;
    const lm = smoothstep(0.36, 1.0, m);
    const sparkleIntensity = this.input.sparkleIntensity ?? 0.7;
    const crisp = clamp01(this.input.cloudCrispness ?? 0.82);

    layerCtx.save();
    layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    layerCtx.clearRect(0, 0, cssSize, cssSize);
    layerCtx.globalCompositeOperation = 'lighter';

    const sparkDrawList: Array<{ x: number; y: number; size: number; alpha: number; idx: number }> = [];

    for (let i = 0; i < this.particles.length; i += stride) {
      const p = this.particles[i];
      const dx0 = p.ox - cx;
      const dy0 = p.oy - cy;
      const dz0 = p.oz;
      const x1 = dx0 * cosY + dz0 * sinY;
      const z1 = -dx0 * sinY + dz0 * cosY;
      const y2 = dy0 * cosX - z1 * sinX;
      const z2 = dy0 * sinX + z1 * cosX;

      const depthNorm = z2 / orbR;
      const wob = 1 + 0.04 * breath + 0.03 * Math.sin(ph * 2 + p.wobblePhase);
      const pScale = 1 + 0.22 * depthNorm;
      const ax = cx + x1 * wob * pScale;
      const ay = cy + y2 * wob * pScale;

      const lx = p.lx + p.driftAmp * Math.sin(p.driftFreq * ph + p.driftPhase);
      const ly = p.ly + p.driftAmp * Math.cos(p.driftFreq * ph + p.driftPhase * 1.3);

      const e = cubicInOut(m * 1.48 - 0.48 * p.rank);
      let x = ax + (lx - ax) * e;
      let y = ay + (ly - ay) * e;
      const bend = Math.sin(Math.PI * e) * 0.34 * p.spin;
      x += -(ly - ay) * bend;
      y += (lx - ax) * bend;

      const waveRaw = p.qo * (1 - m) + p.ql * m - waveOffset + p.hueJitter;
      const wrapped = ((waveRaw % 1) + 1) % 1;
      const u = 1 - Math.abs(2 * wrapped - 1);
      const spriteIdx = Math.min(SPRITE_LEVELS - 1, Math.max(0, Math.round(u * (SPRITE_LEVELS - 1))));

      const depthShade = (1 - e) * (0.76 + 0.34 * depthNorm) + e * (0.68 + 0.42 * p.depth);

      if (p.kind === 'spark') {
        const twinkle = Math.pow(0.5 + 0.5 * Math.sin(p.twinkleFreq * ph * 1.25 + p.twinklePhase), 2.5);
        const sAlpha = clamp01(p.alpha * (0.36 + 0.9 * twinkle) * depthShade * sparkleIntensity);
        if (sAlpha > 0.04) {
          sparkDrawList.push({
            x,
            y,
            size: p.sparkSize * (0.72 + 0.62 * twinkle) * sparkleIntensity,
            alpha: sAlpha,
            idx: spriteIdx,
          });
        }
        continue;
      }

      const rad = p.size * (1 - 0.26 * e) * (0.9 + 0.25 * depthShade);
      const alpha = clamp01(p.alpha * (0.92 + 0.22 * e) * depthShade * (0.86 + 0.32 * breath));
      if (alpha <= 0.01) continue;
      layerCtx.globalAlpha = alpha;
      layerCtx.drawImage(cloudSprites[spriteIdx], x - rad / 2, y - rad / 2, rad, rad);
    }

    if (m < 0.95) {
      const coreAlpha = (1 - m) * (isStaleLike ? 0.06 : 0.095 + 0.055 * this.input.energy + 0.03 * breath);
      const coreGrad = layerCtx.createRadialGradient(cx, cy, 0, cx, cy, cssSize * 0.33);
      coreGrad.addColorStop(0, `rgba(${hiRgb[0]},${hiRgb[1]},${hiRgb[2]},${(coreAlpha * 0.95).toFixed(3)})`);
      coreGrad.addColorStop(0.38, `rgba(${midRgb[0]},${midRgb[1]},${midRgb[2]},${(coreAlpha * 0.6).toFixed(3)})`);
      coreGrad.addColorStop(1, 'rgba(0,0,0,0)');
      layerCtx.globalAlpha = 1;
      layerCtx.fillStyle = coreGrad;
      layerCtx.fillRect(0, 0, cssSize, cssSize);
    }
    layerCtx.restore();

    // 4. Downscaled soft bloom pass
    if (this.theme !== 'high-contrast' && this.degrade.level < 2) {
      const bw = this.bloomCanvas.width;
      const bh = this.bloomCanvas.height;
      bloomCtx.clearRect(0, 0, bw, bh);
      bloomCtx.drawImage(this.layerCanvas, 0, 0, bw, bh);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.24 + 0.1 * breath;
      ctx.drawImage(this.bloomCanvas, 0, 0, cssSize, cssSize);
      ctx.restore();
    }

    // 5. Crisp readable under-mark (silver-slate for Empty/Stale, red-orange for Error, brand palette for Idle)
    if (lm > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      const underBase = this.theme === 'high-contrast' ? 0.88 : isStaleLike ? 0.32 : 0.36;
      ctx.globalAlpha = clamp01((underBase + 0.08 * breath) * lm);
      if (isStaleLike) {
        ctx.globalAlpha *= 0.85;
        ctx.drawImage(this.staleUnderCanvas, 0, 0, cssSize, cssSize);
      } else {
        ctx.drawImage(activeUnderCanvas, 0, 0, cssSize, cssSize);
      }
      ctx.restore();
    }

    // 6. Soft unclipped clouds + outer shimmer sparks (NO sharp border strokes or outline sheen)
    const freeWeight = 1 - crisp * lm;
    if (freeWeight > 0.02) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = freeWeight;
      ctx.drawImage(this.layerCanvas, 0, 0, cssSize, cssSize);

      for (let i = 0; i < sparkDrawList.length; i++) {
        const sp = sparkDrawList[i];
        ctx.globalAlpha = sp.alpha * Math.max(0.45, freeWeight);
        ctx.drawImage(sparkSprites[sp.idx], sp.x - sp.size / 2, sp.y - sp.size / 2, sp.size, sp.size);
      }
      ctx.restore();
    }

    // 7. Clipped glowing interior cloud + bright jewel sparks inside mark (no vector stroke border)
    if (lm > 0.01) {
      clipCtx.save();
      clipCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      clipCtx.clearRect(0, 0, cssSize, cssSize);
      clipCtx.globalCompositeOperation = 'source-over';
      clipCtx.globalAlpha = 1;
      clipCtx.drawImage(this.layerCanvas, 0, 0, cssSize, cssSize);
      clipCtx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < sparkDrawList.length; i++) {
        const sp = sparkDrawList[i];
        clipCtx.globalAlpha = Math.min(1, sp.alpha * 1.2);
        clipCtx.drawImage(sparkSprites[sp.idx], sp.x - sp.size / 2, sp.y - sp.size / 2, sp.size, sp.size);
      }
      clipCtx.globalCompositeOperation = 'destination-in';
      clipCtx.globalAlpha = 1;
      clipCtx.drawImage(this.shapeCanvas, 0, 0, cssSize, cssSize);
      clipCtx.restore();

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp01(crisp * lm * (isStaleLike ? 0.65 : 1.3));
      ctx.drawImage(this.clipCanvas, 0, 0, cssSize, cssSize);
      ctx.restore();
    }

    // 8. Front smart-orbit dots (in front of nebula sphere)
    if (orbitData) {
      this.drawOrbitLayer(
        ctx,
        cx,
        cy,
        orbitData.tracks,
        orbitData.frontDots,
        orbWeight,
        false,
        midRgb,
        dotColors,
      );
    }

    ctx.restore();
    this.lastScriptMs = performance.now() - t0;
    recordFrameScriptTime(this.degrade, nowMs, this.lastScriptMs);
  }
}

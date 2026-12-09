/**
 * OrbEngine — WebGL2 plumbing for the NimOrb v2 particle creature.
 *
 * - GPGPU ping-pong sim (RGBA32F + NEAREST, texelFetch only, no blending in
 *   the sim pass). Requires EXT_color_buffer_float; without it the caller
 *   falls back to the CSS orb.
 * - Fixed-tick accumulator (60 Hz full / 30 Hz avatar), dt-independent
 *   damping in-shader — same creature at any display refresh rate.
 * - Bloom chain unchanged from v1 (RGBA16F only — blend/filter safe).
 * - Degrade ladder WITHOUT reallocating sim state: resolution → bloom →
 *   drawn-particle count. Hysteresis; samples ignored right after init or
 *   visibility changes.
 * - Context loss: preventDefault + full rebuild + re-seed; loseContext() on
 *   destroy so two iframes + route churn can't exhaust the per-origin cap.
 */

import {
  FULLSCREEN_VS, FIELD_FS, FIELD_EXTENT, SIM_FS, RENDER_VS, RENDER_FS,
  BLOOM_BRIGHT_FS, BLUR_FS, COMPOSITE_FS,
} from './shaders';
import { OrbDirector } from './OrbDirector';

export interface EngineOptions {
  mode: 'full' | 'avatar';
  particleCount: number;
  seed?: number;
  /** Disable the degrade ladder (deterministic QA screenshots). */
  noDegrade?: boolean;
}

interface Fbo { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number; }

const PIXEL_BUDGET = { full: 2_200_000, avatar: 300_000 };
/**
 * The avatar runs at the full rate too. Morph and the streaming pulses are now
 * the creature's main motion, and at 30 Hz they visibly stepped — which is a
 * large part of why the sidebar read as a cheap simplification of the big orb.
 * Its canvas is ~130k device px against the full page's ~2.2M, so this is a
 * rounding error in fill cost.
 */
const TICK = { full: 1 / 60, avatar: 1 / 60 };
/**
 * Filament field resolution and refresh cadence. The field is what carries the
 * dendritic detail, so the avatar can no longer afford 128 — the texture is
 * 192^2 RGBA16F = 288 KB and is re-rendered a few times a second.
 */
const FIELD_SIZE = { full: 224, avatar: 192 };
const FIELD_EVERY = { full: 4, avatar: 6 };

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return sh;
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

/** Cache every uniform location once at link time. */
function uniforms(gl: WebGL2RenderingContext, p: WebGLProgram): Record<string, WebGLUniformLocation | null> {
  const out: Record<string, WebGLUniformLocation | null> = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    if (!info) continue;
    const name = info.name.replace(/\[0\]$/, '');
    out[name] = gl.getUniformLocation(p, info.name.replace(/\[0\]$/, '[0]'));
    if (out[name] == null) out[name] = gl.getUniformLocation(p, name);
  }
  return out;
}

function makeFbo(gl: WebGL2RenderingContext, w: number, h: number, internal: number, type: number): Fbo {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
  const filter = internal === gl.RGBA32F ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`FBO incomplete: ${status}`);
  return { fb, tex, w, h };
}

export function detectGpuClass(): 'discrete' | 'integrated' | 'software' | 'none' {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return 'none';
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  if (/SwiftShader|llvmpipe|Software|softpipe/i.test(renderer)) return 'software';
  if (/Intel|HD Graphics|UHD Graphics|Iris|Radeon\(TM\) Graphics|Vega|Mali|Adreno|Apple|PowerVR/i.test(renderer)) return 'integrated';
  if (renderer === '') return 'integrated'; // unknown → conservative
  return 'discrete';
}

export class OrbEngine {
  readonly director: OrbDirector;
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private opts: EngineOptions;

  private texSize = 0;
  private particleCount = 0;
  private drawCount = 0;

  private simA: Fbo | null = null;
  private simB: Fbo | null = null;
  private fieldFbo: Fbo | null = null;
  private attrTex: WebGLTexture | null = null;
  private scene: Fbo | null = null;
  private bright: Fbo | null = null;
  private blur1: Fbo | null = null;
  private blur2: Fbo | null = null;

  private progField: WebGLProgram | null = null;
  private progSim: WebGLProgram | null = null;
  private progRender: WebGLProgram | null = null;
  private progBright: WebGLProgram | null = null;
  private progBlur: WebGLProgram | null = null;
  private progComposite: WebGLProgram | null = null;
  private uField: Record<string, WebGLUniformLocation | null> = {};
  private uSim: Record<string, WebGLUniformLocation | null> = {};
  private uRender: Record<string, WebGLUniformLocation | null> = {};
  private uBright: Record<string, WebGLUniformLocation | null> = {};
  private uBlur: Record<string, WebGLUniformLocation | null> = {};
  private uComposite: Record<string, WebGLUniformLocation | null> = {};

  private maxPointSize = 255;
  private raf = 0;
  private running = false;
  private paused = false;
  private accumulator = 0;
  private lastNow = 0;
  private frame = 0;
  private fieldDirty = true;
  private contextLost = false;

  // Sizing
  private cssW = 0;
  private cssH = 0;
  private devW = 0;
  private devH = 0;
  private worldScale = 1; // device px per world unit

  // Degrade ladder
  private degradeStage = 0; // 0 full, 1 res*0.75, 2 bloom off, 3 half particles, 4 quarter
  private fpsEma = 60;
  private ignoreSamplesUntil = 0;
  private lastDegradeAt = 0;
  bloomEnabled = true;

  onFps: ((fps: number) => void) | null = null;
  onFatal: ((err: unknown) => void) | null = null;
  private fpsFrames = 0;
  private fpsWindowStart = 0;

  constructor(canvas: HTMLCanvasElement, opts: EngineOptions) {
    this.canvas = canvas;
    this.opts = opts;
    this.director = new OrbDirector({ mode: opts.mode, seed: opts.seed });

    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault(); // required, or 'restored' never fires
    this.contextLost = true;
    cancelAnimationFrame(this.raf);
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    try {
      this.buildResources();
      this.ignoreSamplesUntil = performance.now() + 1500;
      if (this.running && !this.paused) this.raf = requestAnimationFrame(this.loop);
    } catch (err) {
      this.onFatal?.(err);
    }
  };

  /** Throws if WebGL2/EXT_color_buffer_float are unavailable. */
  init(cssW: number, cssH: number) {
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      preserveDrawingBuffer: false,
      powerPreference: this.opts.mode === 'avatar' ? 'low-power' : 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 not supported');
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('EXT_color_buffer_float not supported');
    }
    this.gl = gl;
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.maxPointSize = range ? range[1] : 255;

    this.particleCount = this.opts.particleCount;
    this.texSize = Math.ceil(Math.sqrt(this.particleCount));
    this.particleCount = this.texSize * this.texSize;
    this.drawCount = this.particleCount;

    this.setSize(cssW, cssH);
    this.buildResources();
    this.ignoreSamplesUntil = performance.now() + 1500;
  }

  /** (Re)build programs, sim state and FBOs — used on init and context restore. */
  private buildResources() {
    const gl = this.gl!;
    gl.getExtension('EXT_color_buffer_float'); // re-get after restore

    this.progField = link(gl, FULLSCREEN_VS, FIELD_FS);
    this.progSim = link(gl, FULLSCREEN_VS, SIM_FS);
    this.progRender = link(gl, RENDER_VS, RENDER_FS);
    this.progBright = link(gl, FULLSCREEN_VS, BLOOM_BRIGHT_FS);
    this.progBlur = link(gl, FULLSCREEN_VS, BLUR_FS);
    this.progComposite = link(gl, FULLSCREEN_VS, COMPOSITE_FS);
    this.uField = uniforms(gl, this.progField);
    this.uSim = uniforms(gl, this.progSim);
    this.uRender = uniforms(gl, this.progRender);
    this.uBright = uniforms(gl, this.progBright);
    this.uBlur = uniforms(gl, this.progBlur);
    this.uComposite = uniforms(gl, this.progComposite);

    this.buildSimState();
    this.buildScreenFbos();

    // Filament field: RGBA16F so LINEAR filtering is core-safe (32F would
    // need OES_texture_float_linear, which Apple GPUs never expose).
    const fs = FIELD_SIZE[this.opts.mode];
    this.fieldFbo = makeFbo(gl, fs, fs, gl.RGBA16F, gl.HALF_FLOAT);
    this.fieldDirty = true;
    this.fieldPass(); // seed before the first sim step reads it
  }

  private buildSimState() {
    const n = this.texSize;
    const rnd = mulberrySeeded(this.opts.seed);

    // Static attributes: home offset (gaussian-ish unit disc), two hashes.
    const attr = new Float32Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd()) * (0.65 + rnd() * 0.35);
      attr[i * 4] = Math.cos(a) * r;
      attr[i * 4 + 1] = Math.sin(a) * r;
      attr[i * 4 + 2] = rnd();
      attr[i * 4 + 3] = rnd();
    }
    this.attrTex = this.dataTexture(attr, n);

    // Seed positions at home inside the main blob.
    const seedData = new Float32Array(n * n * 4);
    const r0 = this.director.orbRadius;
    for (let i = 0; i < n * n; i++) {
      seedData[i * 4] = attr[i * 4] * r0;
      seedData[i * 4 + 1] = attr[i * 4 + 1] * r0;
    }
    this.simA = this.simFbo(seedData, n);
    this.simB = this.simFbo(null, n);
  }

  private dataTexture(data: Float32Array, n: number): WebGLTexture {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, n, n, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private simFbo(data: Float32Array | null, n: number): Fbo {
    const gl = this.gl!;
    const fbo = makeFbo(gl, n, n, gl.RGBA32F, gl.FLOAT);
    if (data) {
      gl.bindTexture(gl.TEXTURE_2D, fbo.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.FLOAT, data);
    }
    return fbo;
  }

  private buildScreenFbos() {
    const gl = this.gl!;
    const w = this.devW, h = this.devH;
    for (const f of [this.scene, this.bright, this.blur1, this.blur2]) {
      if (f) { gl.deleteFramebuffer(f.fb); gl.deleteTexture(f.tex); }
    }
    this.scene = makeFbo(gl, w, h, gl.RGBA16F, gl.HALF_FLOAT);
    const bw = Math.max(1, Math.floor(w * 0.5));
    const bh = Math.max(1, Math.floor(h * 0.5));
    this.bright = makeFbo(gl, bw, bh, gl.RGBA16F, gl.HALF_FLOAT);
    this.blur1 = makeFbo(gl, bw, bh, gl.RGBA16F, gl.HALF_FLOAT);
    this.blur2 = makeFbo(gl, bw, bh, gl.RGBA16F, gl.HALF_FLOAT);
  }

  /** Compute device size within the pixel budget and update canvas + world. */
  setSize(cssW: number, cssH: number) {
    this.cssW = cssW;
    this.cssH = cssH;
    const budget = PIXEL_BUDGET[this.opts.mode] * (this.degradeStage >= 1 ? 0.55 : 1);
    const dpr = window.devicePixelRatio || 1;
    const capDpr = Math.min(dpr, Math.sqrt(budget / Math.max(cssW * cssH, 1)));
    const eff = Math.max(0.5, Math.min(dpr, capDpr));
    this.devW = Math.max(2, Math.round(cssW * eff));
    this.devH = Math.max(2, Math.round(cssH * eff));
    this.canvas.width = this.devW;
    this.canvas.height = this.devH;
    this.worldScale = Math.min(this.devW, this.devH);
    this.director.setCanvasWorld(this.devW / this.worldScale, this.devH / this.worldScale);
    // Not while the context is lost. A lost context answers every
    // checkFramebufferStatus with FRAMEBUFFER_UNSUPPORTED (36061), so a resize
    // that lands in the window between the loss and its restore threw
    // "FBO incomplete: 36061" out of the resize timer, uncaught. The restore
    // rebuilds every FBO at the size recorded above. `isContextLost()` is read
    // as well as the flag because the 'webglcontextlost' event is delivered
    // asynchronously, after the context is already gone.
    if (this.gl && this.scene && !this.isLost()) this.buildScreenFbos();
  }

  private isLost(): boolean {
    return this.contextLost || (typeof this.gl?.isContextLost === 'function' && this.gl.isContextLost());
  }

  /** Canvas-relative CSS px → world coords. */
  canvasToWorld(px: number, py: number): [number, number] {
    const sx = (px / Math.max(this.cssW, 1)) * this.devW;
    const sy = (py / Math.max(this.cssH, 1)) * this.devH;
    return [(sx - this.devW / 2) / this.worldScale, -(sy - this.devH / 2) / this.worldScale];
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastNow = performance.now();
    this.fpsWindowStart = this.lastNow;
    this.raf = requestAnimationFrame(this.loop);
  }

  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      cancelAnimationFrame(this.raf);
    } else if (this.running && !this.contextLost) {
      this.lastNow = performance.now();
      this.ignoreSamplesUntil = this.lastNow + 1000;
      this.director.onVisibilityResume();
      this.raf = requestAnimationFrame(this.loop);
    }
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    const gl = this.gl;
    if (gl && !this.contextLost) {
      for (const f of [this.simA, this.simB, this.fieldFbo, this.scene, this.bright, this.blur1, this.blur2]) {
        if (f) { gl.deleteFramebuffer(f.fb); gl.deleteTexture(f.tex); }
      }
      if (this.attrTex) gl.deleteTexture(this.attrTex);
      for (const p of [this.progField, this.progSim, this.progRender, this.progBright, this.progBlur, this.progComposite]) {
        if (p) gl.deleteProgram(p);
      }
      // Free the context slot — two iframes + route churn must not exhaust
      // the browser's per-origin context cap (kills the sidebar avatar).
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.gl = null;
  }

  /** Debug helper: force a context loss/restore cycle. */
  debugLoseContext() {
    const ext = this.gl?.getExtension('WEBGL_lose_context');
    if (!ext) return;
    ext.loseContext();
    setTimeout(() => ext.restoreContext(), 500);
  }

  getFps() { return Math.round(this.fpsEma); }
  getParticleCount() { return this.drawCount; }
  getDegradeStage() { return this.degradeStage; }

  private loop = (now: number) => {
    if (!this.running || this.paused || this.contextLost || !this.gl) return;
    try {
      const tick = TICK[this.opts.mode];
      let dt = (now - this.lastNow) / 1000;
      this.lastNow = now;
      if (dt > 0.25) dt = tick; // resumed from a long stall — don't fast-forward
      this.accumulator = Math.min(this.accumulator + dt, tick * 3);

      let stepped = false;
      while (this.accumulator >= tick) {
        this.director.tick(tick);
        this.simStep(tick);
        this.accumulator -= tick;
        stepped = true;
      }
      if (stepped) this.render();

      // FPS bookkeeping (rendered sim frames per second).
      if (stepped) this.fpsFrames++;
      if (now - this.fpsWindowStart >= 1000) {
        const fps = this.fpsFrames * 1000 / (now - this.fpsWindowStart);
        this.fpsFrames = 0;
        this.fpsWindowStart = now;
        if (now > this.ignoreSamplesUntil) {
          this.fpsEma = this.fpsEma * 0.6 + fps * 0.4;
          this.maybeAdjust(now);
        }
        this.onFps?.(Math.round(fps));
      }

      this.frame++;
      this.raf = requestAnimationFrame(this.loop);
    } catch (err) {
      this.onFatal?.(err);
    }
  };

  /**
   * Apply the full visual state for the current stage rather than the delta for
   * the stage just entered. Entry-only deltas cannot be undone, which is what
   * made the ladder one-way.
   */
  private applyStage() {
    const s = this.degradeStage;
    this.bloomEnabled = s < 2;
    this.drawCount = s >= 4 ? Math.floor(this.particleCount / 4)
      : s >= 3 ? Math.floor(this.particleCount / 2)
        : this.particleCount;
    // Reads degradeStage for the pixel budget and rebuilds the bloom chain.
    this.setSize(this.cssW, this.cssH);
  }

  /**
   * Move one rung up or down the quality ladder.
   *
   * This used to only ever go down. On a dashboard left open for days a single
   * bad second — a background tab taking the GPU, a thermal stall, a long
   * main-thread task elsewhere on the page — cost a rung permanently, and the
   * rungs accumulate: the orb ends up at quarter particles with no bloom and
   * stays there until someone reloads. v1 had no ladder at all, so on the
   * always-open sidebar this was a new way for the avatar to get worse over
   * time with no way back.
   *
   * Recovery is deliberately harder to trigger than degradation — a higher
   * threshold and a longer dwell — so the two cannot chatter around one rung.
   */
  private maybeAdjust(now: number) {
    if (this.opts.noDegrade) return;
    const target = this.opts.mode === 'avatar' ? 24 : 30;
    const settle = () => {
      this.lastDegradeAt = now;
      this.ignoreSamplesUntil = now + 1500;
      // Seed between the two thresholds so the next move needs fresh evidence
      // either way. This was 60, which both delayed a second degradation and
      // made getFps() report a confident 60 immediately after a degrade — the
      // misleading reading called out in the handover notes.
      this.fpsEma = target * 1.2;
    };
    if (this.fpsEma < target && now - this.lastDegradeAt > 3000 && this.degradeStage < 4) {
      this.degradeStage++;
      settle();
      this.applyStage();
    } else if (this.fpsEma > target * 1.6 && now - this.lastDegradeAt > 10000
               && this.degradeStage > 0) {
      this.degradeStage--;
      settle();
      this.applyStage();
    }
  }

  /** Re-render the filament field texture (cheap, small, every N frames). */
  private fieldPass() {
    const gl = this.gl!;
    const o = this.director.out;
    const f = this.fieldFbo!;
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
    gl.viewport(0, 0, f.w, f.h);
    gl.useProgram(this.progField!);
    gl.uniform1f(this.uField.uFieldTime, o.fieldPhase);
    gl.uniform1f(this.uField.uExtent, FIELD_EXTENT);
    gl.uniform1f(this.uField.uBranch, o.branch);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private simStep(dt: number) {
    const gl = this.gl!;
    const d = this.director;
    const o = d.out;
    const src = this.simA!;
    const dst = this.simB!;

    if (this.fieldDirty || this.frame % FIELD_EVERY[this.opts.mode] === 0) {
      this.fieldPass();
      this.fieldDirty = false;
    }

    gl.disable(gl.BLEND); // sim NEVER blends (32F target: blending would error)
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, this.texSize, this.texSize);
    gl.useProgram(this.progSim!);
    const u = this.uSim;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(u.uSim, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.attrTex);
    gl.uniform1i(u.uAttr, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldFbo!.tex);
    gl.uniform1i(u.uField, 2);

    gl.uniform1f(u.uDt, dt);
    gl.uniform1f(u.uTimeWrap, o.timeWrap);
    gl.uniform1f(u.uFieldExtent, FIELD_EXTENT);
    gl.uniform1f(u.uFilament, o.filament);
    gl.uniform1f(u.uReach, o.reach);
    gl.uniform1f(u.uTwistWave, o.twistWave);
    gl.uniform2fv(u.uBlobPos, d.blobPos);
    gl.uniform4fv(u.uBlobData, d.blobData);
    gl.uniform4fv(u.uBlobAux, d.blobAux);
    gl.uniform1f(u.uCurlStrength, o.curlStrength);
    gl.uniform1f(u.uSpringK, o.springK);
    gl.uniform1f(u.uDamping, o.damping);
    gl.uniform1f(u.uMaxSpeed, o.maxSpeed);
    gl.uniform3f(u.uStretch, o.stretch[0], o.stretch[1], o.stretch[2]);
    gl.uniform1f(u.uJitter, o.jitter);
    gl.uniform2f(u.uMouseWorld, o.mouseWorld[0], o.mouseWorld[1]);
    gl.uniform1f(u.uMouseRepulse, o.mouseRepulse);
    gl.uniform1f(u.uMouseRadius, o.mouseRadius);
    gl.uniform1f(u.uTentFrac, o.tentFrac);
    gl.uniform2f(u.uTentConeDir, o.tentConeDir[0], o.tentConeDir[1]);
    gl.uniform1f(u.uTentConeCos, o.tentConeCos);
    gl.uniform2fv(u.uTentPts, d.tentPts);
    gl.uniform1f(u.uTentPathLen, o.tentPathLen);
    gl.uniform1f(u.uTentTipLen, o.tentTipLen);
    gl.uniform1f(u.uTentMaxLen, o.tentMaxLen);
    gl.uniform4fv(u.uTentBend, o.tentBend);
    gl.uniform4fv(u.uTentWave, o.tentWave);
    gl.uniform4fv(u.uTentSpring, o.tentSpring);
    gl.uniform4fv(u.uTentBlend, o.tentBlend);
    gl.uniform1f(u.uTentLimp, o.tentLimp);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Swap.
    this.simA = dst;
    this.simB = src;
  }

  private render() {
    const gl = this.gl!;
    const d = this.director;
    const o = d.out;
    const u = this.uRender;

    // ---- Pass 1: particles → scene FBO (RGBA16F, premultiplied blend) ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene!.fb);
    gl.viewport(0, 0, this.devW, this.devH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.progRender!);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.simA!.tex);
    gl.uniform1i(u.uSim, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.attrTex);
    gl.uniform1i(u.uAttr, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldFbo!.tex);
    gl.uniform1i(u.uField, 2);
    gl.uniform1f(u.uFieldExtent, FIELD_EXTENT);

    gl.uniform2f(u.uWorldToClip, 2 * this.worldScale / this.devW, 2 * this.worldScale / this.devH);
    // Point size from ink density, not from an absolute pixel scale. Sprite
    // diameter ∝ orbDiameter / sqrt(particleCount) keeps coverage constant as
    // the canvas or the particle budget changes. The old absolute formula
    // collapsed to ~2.2 device px in the 180 px sidebar box, which is below
    // the width the soft falloff in RENDER_FS needs to render anything but a
    // hard dot — that, plus too few particles, is why the avatar looked like
    // dust next to the full orb. The avatar is deliberately denser: it has
    // far fewer pixels to say the same thing with.
    const density = this.opts.mode === 'avatar' ? 1.45 : 1.0;
    // Floor of 2.0: below that the sprite is a single hard pixel and the soft
    // falloff in RENDER_FS has nowhere to fall off, which is what turned the
    // avatar into sandpaper at devicePixelRatio 1.
    const size = 1.21 * density * this.worldScale / Math.sqrt(this.particleCount);
    gl.uniform1f(u.uPointSize, Math.max(2.0, Math.min(size, 12)));
    gl.uniform1f(u.uMaxPointSize, this.maxPointSize);
    gl.uniform1f(u.uTimeWrap, o.timeWrap);
    gl.uniform1f(u.uFrame, this.frame % 100000);
    gl.uniform1f(u.uBrightness, o.brightness);
    gl.uniform1f(u.uAlert, o.alert);
    gl.uniform1f(u.uPulsePhase, o.pulsePhase);
    gl.uniform1f(u.uPulseWave, o.pulseWave);
    gl.uniform1f(u.uPulseAmt, o.pulseAmt);
    gl.uniform2fv(u.uBlobPos, d.blobPos);
    gl.uniform4fv(u.uBlobData, d.blobData);
    gl.uniform4fv(u.uBlobAux, d.blobAux);
    gl.uniform3fv(u.uBlobEdge, d.blobEdge);
    gl.uniform3fv(u.uBlobCore, d.blobCore);
    gl.uniform3f(u.uPrevEdge, o.prevEdge[0], o.prevEdge[1], o.prevEdge[2]);
    gl.uniform3f(u.uPrevCore, o.prevCore[0], o.prevCore[1], o.prevCore[2]);
    gl.uniform1f(u.uWipeFront, o.wipeFront);
    gl.uniform1f(u.uSparkle, o.sparkle);
    gl.uniform1f(u.uFlicker, o.flicker);
    gl.uniform1f(u.uTentFrac, o.tentFrac);
    gl.uniform2f(u.uTentConeDir, o.tentConeDir[0], o.tentConeDir[1]);
    gl.uniform1f(u.uTentConeCos, o.tentConeCos);
    gl.uniform1f(u.uTentPathLen, o.tentPathLen);
    gl.uniform1f(u.uTentTipLen, o.tentTipLen);
    gl.uniform1f(u.uTentMaxLen, o.tentMaxLen);
    gl.uniform4fv(u.uTentBend, o.tentBend);
    gl.uniform4fv(u.uTentBlend, o.tentBlend);

    gl.drawArrays(gl.POINTS, 0, this.drawCount);

    if (this.bloomEnabled) {
      const bw = this.bright!.w, bh = this.bright!.h;
      gl.disable(gl.BLEND);

      // ---- Pass 2: bright extract ----
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bright!.fb);
      gl.viewport(0, 0, bw, bh);
      gl.useProgram(this.progBright!);
      gl.uniform1i(this.uBright.uTexture, 0);
      gl.uniform1f(this.uBright.uThreshold, 0.3);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.scene!.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // ---- Pass 3/4: separable blur ----
      gl.useProgram(this.progBlur!);
      gl.uniform1i(this.uBlur.uTexture, 0);
      gl.uniform2f(this.uBlur.uResolution, bw, bh);
      // Keep the halo a constant fraction of the creature, not of the screen:
      // 417 device px is the full page's orb radius, which the fixed kernel
      // was tuned against.
      const orbPx = this.director.orbRadius * this.worldScale;
      gl.uniform1f(this.uBlur.uBlurScale, Math.max(0.25, Math.min(orbPx / 417, 1.6)));
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.blur1!.fb);
      gl.uniform2f(this.uBlur.uDirection, 1, 0);
      gl.bindTexture(gl.TEXTURE_2D, this.bright!.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.blur2!.fb);
      gl.uniform2f(this.uBlur.uDirection, 0, 1);
      gl.bindTexture(gl.TEXTURE_2D, this.blur1!.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // ---- Pass 5: composite to screen ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.devW, this.devH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.useProgram(this.progComposite!);
    gl.uniform1i(this.uComposite.uScene, 0);
    gl.uniform1i(this.uComposite.uBloom, 1);
    // Slightly hotter bloom on the avatar: at 180 px the glow between strands
    // is most of what communicates structure.
    const bloomIntensity = this.opts.mode === 'avatar' ? 1.05 : 0.85;
    gl.uniform1f(this.uComposite.uBloomIntensity, this.bloomEnabled ? bloomIntensity : 0.0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scene!.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, (this.bloomEnabled ? this.blur2! : this.scene!).tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function mulberrySeeded(seed?: number) {
  let a = (seed ?? (Math.random() * 2 ** 31) | 0) >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

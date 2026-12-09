/**
 * NimOrbV2 — thin React wrapper around OrbEngine/OrbDirector.
 * Fills its parent container; pauses when hidden or scrolled out of view.
 */

import { useEffect, useRef, useState } from 'react';
import { OrbEngine, detectGpuClass } from '../engine/OrbEngine';
import type { OrbStatusPayload, OrbState } from '../engine/OrbDirector';
import './NimOrbV2.css';

export interface NimOrbV2Props {
  mode: 'full' | 'avatar';
  status?: OrbStatusPayload | null;
  /** Legacy single-state input (?state= / orb-state); ignored once status is set. */
  legacyState?: OrbState;
  particleCount?: number;
  seed?: number;
  noDegrade?: boolean;
  showFps?: boolean;
  onEngine?: (engine: OrbEngine | null) => void;
}

function defaultParticleCount(mode: 'full' | 'avatar'): number {
  const gpu = detectGpuClass();
  if (mode === 'avatar') {
    // 25,600 (160^2) rather than 9,216. The avatar's canvas is ~130k device px,
    // so this costs almost nothing in fill rate — the sim texture is 160^2 and
    // the sprites are ~4 px — but it is the difference between a scatter of
    // dots and a body with visible filament structure.
    return gpu === 'software' ? 4096 : 25600;
  }
  switch (gpu) {
    case 'software': return 8000;
    case 'integrated': return 36000;
    case 'none': return 0;
    default: return 50176;
  }
}

export function NimOrbV2({
  mode,
  status = null,
  legacyState,
  particleCount,
  seed,
  noDegrade,
  showFps = false,
  onEngine,
}: NimOrbV2Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<OrbEngine | null>(null);
  const [failed, setFailed] = useState(false);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const statusEverRef = useRef(false);
  const onEngineRef = useRef(onEngine);
  onEngineRef.current = onEngine;

  // Engine lifecycle (mount once).
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const count = particleCount ?? defaultParticleCount(mode);
    if (count <= 0) { setFailed(true); return; }

    const engine = new OrbEngine(canvas, { mode, particleCount: count, seed, noDegrade });
    engine.onFatal = (err) => {
      console.error('NimOrb engine fatal:', err);
      setFailed(true);
      engine.destroy();
      engineRef.current = null;
      if ((window as any).__nimOrbEngine === engine) delete (window as any).__nimOrbEngine;
      onEngineRef.current?.(null);
    };
    engine.onFps = (fps) => {
      if (fpsRef.current) {
        fpsRef.current.textContent = `${fps} FPS · ${engine.getParticleCount().toLocaleString()}p`;
      }
    };

    const rect = container.getBoundingClientRect();
    try {
      engine.init(Math.max(rect.width, 32), Math.max(rect.height, 32));
    } catch (err) {
      console.error('NimOrb init failed:', err);
      setFailed(true);
      engine.destroy();
      return;
    }
    engineRef.current = engine;
    onEngineRef.current?.(engine);
    (window as any).__nimOrbEngine = engine; // QA/debug introspection
    if (status) engine.director.applyStatus(status);
    engine.start();

    // Resize (debounced).
    let resizeTimer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const r = container.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        // A timer callback has no caller to catch for it: a failure here would
        // be an uncaught page error. Route it to the same fallback as init.
        try {
          engine.setSize(r.width, r.height);
        } catch (err) {
          engine.onFatal?.(err);
        }
      }, 150);
    });
    ro.observe(container);

    // Pause when hidden or out of view.
    let inView = true;
    const applyPause = () => engine.setPaused(document.hidden || !inView);
    const io = new IntersectionObserver((entries) => {
      inView = entries[0]?.isIntersecting ?? true;
      applyPause();
    });
    io.observe(container);
    document.addEventListener('visibilitychange', applyPause);

    // Mouse.
    const onMove = (e: MouseEvent | TouchEvent) => {
      const r = canvas.getBoundingClientRect();
      let cx: number, cy: number;
      if ('touches' in e) {
        if (e.touches.length === 0) return;
        cx = e.touches[0].clientX; cy = e.touches[0].clientY;
      } else {
        cx = e.clientX; cy = e.clientY;
      }
      const [wx, wy] = engine.canvasToWorld(cx - r.left, cy - r.top);
      engine.director.setMouse(wx, wy, true);
    };
    const onLeave = () => {
      engine.director.setMouse(0, 0, false);
    };
    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('touchmove', onMove, { passive: true });
    canvas.addEventListener('touchstart', onMove, { passive: true });
    canvas.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('touchend', onLeave);

    return () => {
      window.clearTimeout(resizeTimer);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', applyPause);
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('touchmove', onMove);
      canvas.removeEventListener('touchstart', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('touchend', onLeave);
      engine.destroy();
      engineRef.current = null;
      if ((window as any).__nimOrbEngine === engine) delete (window as any).__nimOrbEngine;
      onEngineRef.current?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Status feed → director.
  useEffect(() => {
    if (!status) return;
    statusEverRef.current = true;
    engineRef.current?.director.applyStatus(status);
  }, [status]);

  // Legacy single state (only until a full status arrives).
  useEffect(() => {
    if (!legacyState || statusEverRef.current) return;
    engineRef.current?.director.setMainState(legacyState);
  }, [legacyState]);

  return (
    <div ref={containerRef} className={`nim-orb-v2 nim-orb-v2--${mode}`}>
      {failed ? (
        <div className="nim-orb-v2__fallback">
          <div className="nim-orb-v2__fallback-orb" />
        </div>
      ) : (
        <canvas ref={canvasRef} className="nim-orb-v2__canvas" />
      )}
      {showFps && !failed && (
        <div className="nim-orb-v2__fps"><span ref={fpsRef}>— FPS</span></div>
      )}
    </div>
  );
}

export default NimOrbV2;

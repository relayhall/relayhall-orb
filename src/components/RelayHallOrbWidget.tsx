import { useEffect, useMemo, useRef, useState } from 'react';
import {
  applyHostTheme,
  readHostTheme,
  readReducedMotion,
  sendIframeResize,
  sendPluginOpen,
  subscribeBridge,
  type HostTheme,
} from '../core/bridgeClient';
import {
  normalizeOrbBranding,
  orbState,
  type OrbBridgePayload,
  type OrbHysteresisMemory,
} from '../core/orbState';
import { resolveActiveDesign } from '../design/catalogue';
import { parseAndValidateSvg } from '../design/validatorCore.js';
import { NebulaMorphEngine } from '../nebula/NebulaMorphEngine';
import type { MotionSetting } from '../nebula/morphController';
import { NimOrbV2 } from '../designs/classic/components/NimOrbV2';
import { projectOrb as projectClassicOrb } from '../designs/classic/telemetry';
import './RelayHallOrbWidget.css';

const ANNOUNCE_THROTTLE_MS = 30_000;
const MIN_COMPACT_SIZE = 88;
const MAX_COMPACT_SIZE = 224;
const FULL_PAGE_MAX_SIZE = 640;

function readMotionSetting(bridge: OrbBridgePayload | null): MotionSetting {
  const val = bridge?.settings?.values?.motion;
  if (val === 'gentle' || val === 'still' || val === 'full') return val;
  return 'full';
}

function clampCompactWidth(width: number): number {
  return Math.min(MAX_COMPACT_SIZE, Math.max(MIN_COMPACT_SIZE, Math.floor(width)));
}

function computeFullPageSize(win: Window): number {
  const vw = Math.floor(win.innerWidth * 0.86);
  return Math.min(FULL_PAGE_MAX_SIZE, Math.max(200, vw || FULL_PAGE_MAX_SIZE));
}

export function RelayHallOrbWidget({ compact = true }: { compact?: boolean }) {
  const [frame, setFrame] = useState<{ bridge: OrbBridgePayload | null; receivedAt: number }>({
    bridge: null,
    receivedAt: 0,
  });
  const [now, setNow] = useState(() => Date.now());
  const [theme, setTheme] = useState<HostTheme>(() => readHostTheme(window) ?? 'relay-dark');
  const [reducedMotion, setReducedMotion] = useState(() => readReducedMotion(window));
  const [announcement, setAnnouncement] = useState('');
  const [boxSize, setBoxSize] = useState<number>(() =>
    compact ? 220 : computeFullPageSize(window),
  );

  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<NebulaMorphEngine | null>(null);
  const hysteresisRef = useRef<OrbHysteresisMemory>({ lastActiveAt: null });
  const announceMetaRef = useRef<{ lastText: string; lastAt: number }>({ lastText: '', lastAt: 0 });
  const lastPostedHeightRef = useRef<number>(0);

  useEffect(() => {
    const stopBridge = subscribeBridge(window, (payload, receivedAt) => {
      if (payload) {
        const activeFromAgents =
          payload.agents?.schemaVersion === 'rh.plugin.agents/1' ? payload.agents.active : null;
        const hasActiveSession =
          activeFromAgents !== null
            ? activeFromAgents >= 1
            : (payload.sessions ?? []).some((s) => s?.state === 'active');
        if (hasActiveSession) {
          hysteresisRef.current.lastActiveAt = receivedAt;
        }
      }
      setFrame({ bridge: payload, receivedAt });
    });
    const stopTheme = applyHostTheme(window, (t) => setTheme(t));
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onMotion = () => setReducedMotion(readReducedMotion(window));
    mq?.addEventListener?.('change', onMotion);

    return () => {
      stopBridge();
      stopTheme();
      window.clearInterval(timer);
      mq?.removeEventListener?.('change', onMotion);
    };
  }, []);

  // Responsive 1:1 square sizing & iframeResize height sync in compact sidebar widget
  useEffect(() => {
    if (!compact) {
      const updateFull = () => setBoxSize(computeFullPageSize(window));
      updateFull();
      window.addEventListener('resize', updateFull);
      return () => window.removeEventListener('resize', updateFull);
    }

    const root = rootRef.current;
    const syncCompactSize = (measuredWidth: number) => {
      const availH = window.innerHeight > 0 ? window.innerHeight : MAX_COMPACT_SIZE;
      const w = clampCompactWidth(Math.min(measuredWidth, availH));
      setBoxSize((prev) => (prev === w ? prev : w));
      if (lastPostedHeightRef.current !== w) {
        lastPostedHeightRef.current = w;
        sendIframeResize(window, w);
      }
    };

    const initialW = root?.getBoundingClientRect().width ?? 0;
    if (initialW > 0) syncCompactSize(initialW);
    else if (window.innerWidth > 0) syncCompactSize(window.innerWidth);

    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      const w = entry?.contentRect?.width || root.getBoundingClientRect().width;
      if (w > 0) syncCompactSize(w);
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [compact]);

  const view = useMemo(
    () => orbState(frame.bridge, frame.receivedAt, now, hysteresisRef.current),
    [frame, now],
  );

  const activeDesign = useMemo(
    () => resolveActiveDesign(frame.bridge?.settings?.values?.design),
    [frame.bridge],
  );

  const branding = useMemo(
    () => normalizeOrbBranding(frame.bridge?.appearance?.orbBranding, parseAndValidateSvg),
    [frame.bridge?.appearance?.orbBranding],
  );

  const motionSetting = useMemo(() => readMotionSetting(frame.bridge), [frame.bridge]);

  // Throttled polite live-region announcements (at most once per 30 s on change)
  useEffect(() => {
    if (view.caption === announceMetaRef.current.lastText) return;
    const elapsed = now - announceMetaRef.current.lastAt;
    if (announceMetaRef.current.lastAt === 0 || elapsed >= ANNOUNCE_THROTTLE_MS) {
      announceMetaRef.current = { lastText: view.caption, lastAt: now };
      setAnnouncement(view.caption);
    }
  }, [view.caption, now]);

  // Nebula Canvas 2D lifecycle when not in Classic mode (persists across resizes/branding edits)
  useEffect(() => {
    if (activeDesign.mode !== 'nebula') {
      engineRef.current?.destroy();
      engineRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new NebulaMorphEngine(canvas, activeDesign.design, boxSize);
    engineRef.current = engine;

    let offscreen = false;
    const syncVis = () => engine.setVisibility(document.hidden, offscreen);
    document.addEventListener('visibilitychange', syncVis);

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        offscreen = entries.some((e) => !e.isIntersecting);
        syncVis();
      });
      io.observe(canvas);
    }

    return () => {
      document.removeEventListener('visibilitychange', syncVis);
      io?.disconnect();
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [activeDesign.mode, compact]);

  // Live canvas resize without rebuilding or leaking offscreen buffers
  useEffect(() => {
    if (activeDesign.mode !== 'nebula' || !engineRef.current) return;
    engineRef.current.resize(boxSize);
  }, [activeDesign.mode, boxSize]);

  // Live state, design & orbBranding updates
  useEffect(() => {
    if (activeDesign.mode !== 'nebula' || !engineRef.current) return;
    engineRef.current.setDesign(activeDesign.design);
    engineRef.current.update({
      state: view.state,
      energy: view.energy,
      targetMorph: view.targetMorph,
      hold: view.hold,
      theme,
      motionSetting,
      reducedMotion,
      activeCount: view.activeCount,
      orbitMode: 'smart-dots',
      orbitSpeed: 1.0,
      cloudCrispness: 0.82,
      sparkleIntensity: 0.85,
      branding,
    });
  }, [activeDesign, view, theme, motionSetting, reducedMotion, branding]);

  const classicView = useMemo(() => {
    if (activeDesign.mode !== 'classic') return null;
    return projectClassicOrb(frame.bridge as any, frame.receivedAt, now);
  }, [activeDesign.mode, frame, now]);

  const brandingModeLabel =
    branding.mode === 'text'
      ? 'Custom text'
      : branding.mode === 'svg'
        ? 'Custom SVG'
        : 'Default RH';

  const compactButtonStyle = compact ? { width: `${boxSize}px`, height: `${boxSize}px` } : undefined;

  return (
    <main
      ref={rootRef}
      data-theme={theme}
      className={`rh-orb-widget ${compact ? 'rh-orb-widget--compact' : 'rh-orb-widget--full'}`}
    >
      <button
        type="button"
        className="rh-orb-button"
        style={compactButtonStyle}
        aria-label={view.buttonAriaLabel}
        title={view.caption}
        onClick={() => sendPluginOpen(window, 'sessions')}
      >
        <div className="rh-orb-scale-layer">
          {activeDesign.mode === 'classic' ? (
            <div className="rh-orb-classic-slot" aria-hidden="true">
              {reducedMotion || motionSetting === 'still' ? (
                <div className="static-orb" />
              ) : (
                <NimOrbV2 mode={compact ? 'avatar' : 'full'} status={classicView?.payload ?? null} />
              )}
            </div>
          ) : (
            <canvas ref={canvasRef} className="rh-orb-canvas" aria-hidden="true" />
          )}
        </div>

        {view.hold?.held && (
          <span className="rh-orb-hold-badge" aria-hidden="true">
            <svg width="8" height="10" viewBox="0 0 8 10" style={{ display: 'inline-block', verticalAlign: '-1px', marginRight: '3px' }}>
              <rect x="1" y="1" width="2" height="8" fill="currentColor" />
              <rect x="5" y="1" width="2" height="8" fill="currentColor" />
            </svg>
            {view.hold.connections}
          </span>
        )}
        <span
          className={`rh-orb-pill ${
            view.state === 'working'
              ? 'rh-orb-pill--working'
              : view.state === 'error'
                ? 'rh-orb-pill--error'
                : ''
          }`}
          aria-hidden="true"
        >
          {view.pillText}
        </span>
      </button>

      {!compact && (
        <section className="rh-orb-full-meta" aria-label="Activity summary">
          <strong>{view.caption}</strong>
          <span>
            Design: {activeDesign.mode === 'classic' ? 'Classic' : activeDesign.design.label} · Branding:{' '}
            {brandingModeLabel} · Motion: {reducedMotion ? 'reduced' : motionSetting}
          </span>
          <span className="rh-orb-full-hint">
            Customize logo and colors in Administration → Appearance
          </span>
        </section>
      )}

      <div className="rh-orb-sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </main>
  );
}

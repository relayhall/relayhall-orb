export type OrbVisualState = 'error' | 'empty' | 'working' | 'stale' | 'idle';

export interface BridgeSession {
  sessionRef: string;
  connectorId: string;
  sourceProduct: string;
  state: 'active' | 'idle' | 'stale' | 'finished';
  lastSeenAt: string;
}

export interface BridgeAgentsSummary {
  schemaVersion: 'rh.plugin.agents/1';
  whose: 'mine';
  shortSessions: 'excluded';
  active: number;
  idle: number;
  stale: number;
  finished: number;
  capped: boolean;
  observedAt: string;
}

export interface BridgeHoldsSummary {
  schemaVersion: 'rh.plugin.holds/1';
  held: boolean | null;
  connections: number | null;
  observedAt?: string;
  reason?: string;
}

export type OrbBrandingMode = 'default' | 'text' | 'svg';

export interface OrbBrandingConfig {
  mode?: OrbBrandingMode | string | null;
  text?: string | null;
  svg?: string | null;
  colors?: string[] | null;
}

export interface NormalizedOrbBranding {
  mode: OrbBrandingMode;
  text: string | null;
  svg: string | null;
  colors: string[] | null;
}

export const DEFAULT_ORB_TEAL_STOPS = [
  '#0d9488',
  '#14b8a6',
  '#2dd4bf',
  '#22d3ee',
  '#99f6e4',
] as const;

export const MAX_ORB_BRAND_TEXT_LEN = 12;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function hexToRgbTuple(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbTupleToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function rgbToHslTuple(r: number, g: number, b: number): [number, number, number] {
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

function hslToRgbTuple(h: number, s: number, l: number): [number, number, number] {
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
 * Validates 1..4 `#rrggbb` hex strings, expanding a single color into a 4-stop tonal ramp.
 * Returns `null` when absent or invalid so callers fall back to default RelayHall teal stops.
 */
export function expandBrandingColors(rawColors: unknown): string[] | null {
  if (!Array.isArray(rawColors) || rawColors.length < 1 || rawColors.length > 4) {
    return null;
  }
  const normalized: string[] = [];
  for (const item of rawColors) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!HEX_COLOR_RE.test(trimmed)) return null;
    normalized.push(trimmed.toLowerCase());
  }
  if (normalized.length >= 2) {
    return normalized;
  }

  const anchor = normalized[0];
  const [r, g, b] = hexToRgbTuple(anchor);
  const [h, s, l] = rgbToHslTuple(r, g, b);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const deep = hslToRgbTuple(h, s === 0 ? 0 : clamp(s * 1.05, 0.35, 1), clamp(l * 0.62, 0.18, 0.44));
  const midHi = hslToRgbTuple(h, s === 0 ? 0 : clamp(s * 0.96, 0.3, 1), clamp(l + (1 - l) * 0.28, 0.44, 0.78));
  const bright = hslToRgbTuple(h, s === 0 ? 0 : clamp(s * 0.92, 0.25, 1), clamp(l + (1 - l) * 0.58, 0.64, 0.9));

  return [
    rgbTupleToHex(deep[0], deep[1], deep[2]),
    anchor,
    rgbTupleToHex(midHi[0], midHi[1], midHi[2]),
    rgbTupleToHex(bright[0], bright[1], bright[2]),
  ];
}

/**
 * Normalizes `appearance.orbBranding` from the host bridge into safe rendering config.
 * Invalid modes, empty/control text, or disallowed SVGs fail closed to `'default'`.
 */
export function normalizeOrbBranding(
  raw: OrbBrandingConfig | null | undefined,
  validateSvg?: (svg: string) => unknown,
): NormalizedOrbBranding {
  if (!raw || typeof raw !== 'object') {
    return { mode: 'default', text: null, svg: null, colors: null };
  }
  const colors = expandBrandingColors(raw.colors);
  const mode = raw.mode;

  if (mode === 'text') {
    if (typeof raw.text === 'string' && !CONTROL_CHAR_RE.test(raw.text)) {
      const trimmed = raw.text.trim().slice(0, MAX_ORB_BRAND_TEXT_LEN);
      if (trimmed.length >= 1) {
        return { mode: 'text', text: trimmed, svg: null, colors };
      }
    }
    return { mode: 'default', text: null, svg: null, colors };
  }

  if (mode === 'svg') {
    if (typeof raw.svg === 'string' && raw.svg.trim().length > 0) {
      const candidate = raw.svg.trim();
      if (validateSvg) {
        try {
          validateSvg(candidate);
          return { mode: 'svg', text: null, svg: candidate, colors };
        } catch {
          return { mode: 'default', text: null, svg: null, colors };
        }
      }
      return { mode: 'svg', text: null, svg: candidate, colors };
    }
    return { mode: 'default', text: null, svg: null, colors };
  }

  return { mode: 'default', text: null, svg: null, colors };
}

export interface OrbBridgePayload {
  schemaVersion?: string;
  observedAt?: string;
  error?: string;
  sessions?: BridgeSession[];
  agents?: BridgeAgentsSummary;
  quotas?: {
    holds?: BridgeHoldsSummary;
  };
  holds?: BridgeHoldsSummary;
  settings?: {
    values?: Record<string, unknown>;
    sources?: Record<string, string>;
  };
  appearance?: {
    orbBranding?: OrbBrandingConfig | null;
  } | null;
}

export interface OrbHoldOverlay {
  held: boolean;
  connections: number;
}

export interface OrbViewModel {
  state: OrbVisualState;
  activeCount: number;
  capped: boolean;
  staleCount: number;
  displayCount: string;
  pillText: string;
  energy: number;
  targetMorph: number;
  caption: string;
  buttonAriaLabel: string;
  hold: OrbHoldOverlay | null;
}

export const BRIDGE_SILENCE_ERROR_MS = 45_000;
export const WORKING_HYSTERESIS_MS = 20_000;

export interface OrbHysteresisMemory {
  lastActiveAt: number | null;
}

function clampNonNegInt(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function readHoldOverlay(bridge: OrbBridgePayload | null): OrbHoldOverlay | null {
  if (!bridge) return null;
  const h = bridge.quotas?.holds ?? bridge.holds;
  if (!h || h.schemaVersion !== 'rh.plugin.holds/1') return null;
  if (h.held !== true) return null;
  const connections = clampNonNegInt(h.connections);
  return { held: true, connections };
}

function resolveCounts(bridge: OrbBridgePayload): {
  active: number;
  idle: number;
  stale: number;
  finished: number;
  capped: boolean;
  totalRows: number;
} {
  if (bridge.agents && bridge.agents.schemaVersion === 'rh.plugin.agents/1') {
    const active = clampNonNegInt(bridge.agents.active);
    const idle = clampNonNegInt(bridge.agents.idle);
    const stale = clampNonNegInt(bridge.agents.stale);
    const finished = clampNonNegInt(bridge.agents.finished);
    const capped = active >= 200;
    return { active, idle, stale, finished, capped, totalRows: active + idle + stale + finished };
  }
  const sessions = Array.isArray(bridge.sessions) ? bridge.sessions : [];
  let active = 0;
  let idle = 0;
  let stale = 0;
  let finished = 0;
  for (const s of sessions) {
    if (!s || typeof s !== 'object') continue;
    if (s.state === 'active') active++;
    else if (s.state === 'stale') stale++;
    else if (s.state === 'finished') finished++;
    else if (s.state === 'idle') idle++;
  }
  const capped = active >= 200;
  return { active, idle, stale, finished, capped, totalRows: sessions.length };
}

/**
 * Pure state machine for the RelayHall Orb (Design section 2 + K-B + K-C).
 * First match wins: error -> empty -> working -> stale -> idle.
 * Hold is an additive overlay on states 2..5 when holds.held === true.
 */
export function orbState(
  bridge: OrbBridgePayload | null,
  receivedAt: number,
  now: number,
  memory?: OrbHysteresisMemory,
): OrbViewModel {
  const silentTooLong = !bridge || receivedAt <= 0 || now - receivedAt >= BRIDGE_SILENCE_ERROR_MS;
  if (!bridge || bridge.error === 'unavailable' || silentTooLong) {
    const caption = 'Activity unavailable: cannot reach RelayHall';
    return {
      state: 'error',
      activeCount: 0,
      capped: false,
      staleCount: 0,
      displayCount: '!',
      pillText: '!',
      energy: 0,
      targetMorph: 1,
      caption,
      buttonAriaLabel: `${caption}. Open agent sessions`,
      hold: null,
    };
  }

  const counts = resolveCounts(bridge);
  const hold = readHoldOverlay(bridge);
  const holdSuffix = hold
    ? `. Usage hold on ${hold.connections} connection${hold.connections === 1 ? '' : 's'}`
    : '';

  const hasSessionsArray = Array.isArray(bridge.sessions);
  const isEmpty = counts.totalRows === 0 && (!hasSessionsArray || bridge.sessions!.length === 0);

  if (isEmpty && (!memory?.lastActiveAt || now - memory.lastActiveAt >= WORKING_HYSTERESIS_MS)) {
    const caption = `No agents reporting yet${holdSuffix}`;
    return {
      state: 'empty',
      activeCount: 0,
      capped: false,
      staleCount: 0,
      displayCount: '0',
      pillText: '0',
      energy: 0,
      targetMorph: 1,
      caption,
      buttonAriaLabel: `${caption}. Open agent sessions`,
      hold,
    };
  }

  // Hysteresis: entering working is immediate; leaving working waits 20 s after last active reading.
  const withinHysteresis =
    counts.active === 0 &&
    memory?.lastActiveAt != null &&
    now - memory.lastActiveAt < WORKING_HYSTERESIS_MS;

  if (counts.active >= 1 || withinHysteresis) {
    const effectiveActive = counts.active >= 1 ? counts.active : 0;
    const displayCount = counts.capped ? '200+' : String(effectiveActive);
    const energy = effectiveActive > 0 ? Math.min(1, Math.log2(1 + effectiveActive) / 3) : 0.25;
    const noun = effectiveActive === 1 ? 'agent' : 'agents';
    const caption =
      effectiveActive > 0
        ? `${displayCount} of your ${noun} working${holdSuffix}`
        : `Your agents were recently active${holdSuffix}`;
    return {
      state: 'working',
      activeCount: effectiveActive,
      capped: counts.capped,
      staleCount: counts.stale,
      displayCount,
      pillText: displayCount,
      energy,
      targetMorph: 0,
      caption,
      buttonAriaLabel: `${caption}. Open agent sessions`,
      hold,
    };
  }

  if (counts.stale >= 1) {
    const noun = counts.stale === 1 ? 'agent' : 'agents';
    const caption = `${counts.stale} of your ${noun} stopped reporting${holdSuffix}`;
    return {
      state: 'stale',
      activeCount: 0,
      capped: false,
      staleCount: counts.stale,
      displayCount: '0',
      pillText: '0',
      energy: 0.18,
      targetMorph: 0.35,
      caption,
      buttonAriaLabel: `${caption}. Open agent sessions`,
      hold,
    };
  }

  const caption = `Your agents are idle${holdSuffix}`;
  return {
    state: 'idle',
    activeCount: 0,
    capped: false,
    staleCount: 0,
    displayCount: '0',
    pillText: '0',
    energy: 0,
    targetMorph: 1,
    caption,
    buttonAriaLabel: `${caption}. Open agent sessions`,
    hold,
  };
}
